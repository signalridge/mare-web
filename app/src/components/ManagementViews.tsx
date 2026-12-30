import {
  AlertTriangle,
  ArrowLeft,
  Blocks,
  CheckCircle2,
  Eye,
  Lock,
  RefreshCw,
  Search,
  Server,
  SlidersHorizontal,
  Trash2,
} from "lucide-solid";
import { createEffect, createMemo, createSignal, For, Match, Show, Switch, untrack } from "solid-js";
import { RpcCallError } from "../rpc/client";
import type {
  ConfigDescribeResult,
  McpPromptInfo,
  McpResourceInfo,
  McpServerStatus,
  McpToolInfo,
  OptionDescriptor,
  PluginsActionResult,
  PluginsListResult,
  PluginUpdateCheck,
} from "../rpc/types";
import {
  hostLocale,
  localeLabel,
  localeOverride,
  navigatorLocale,
  setLocaleOverride,
  supportedHostLocale,
  t,
  tCount,
  type SupportedLocale,
} from "../i18n";
import { formatProvidesCount, formatStatusLabel } from "../i18n/format";
import {
  enableBrowserNotifications,
  notifyUnavailableReason,
  readNotifyPreference,
  writeNotifyPreference,
} from "../state/attention";
import type { MareStore } from "../state/store";
import { Button } from "./ui/button";

function classifyRpcFailure(err: unknown): { kind: "denied" | "missing" | "error"; message: string } {
  const message = err instanceof Error ? err.message : String(err);
  if (err instanceof RpcCallError) {
    const codeStr = err.rpcCode;
    if (codeStr === "denied" || /denied|permission|unauthorized|requires primary/i.test(message)) {
      return { kind: "denied", message };
    }
    if (
      err.code === -32601 ||
      codeStr === "method_not_found" ||
      /method not found/i.test(message)
    ) {
      return { kind: "missing", message };
    }
  } else {
    if (/denied|requires primary/i.test(message)) return { kind: "denied", message };
    if (/method not found/i.test(message)) return { kind: "missing", message };
  }
  return { kind: "error", message };
}

function ManagementHeader(props: {
  title: string;
  subtitle: string;
  onBack: () => void;
  onRefresh?: () => void;
  refreshing?: boolean;
  actions?: any;
  testId: string;
}) {
  return (
    <header class="mgmt-header" data-component={props.testId}>
      <div class="mgmt-header-main">
        <Button size="sm" variant="ghost" onClick={props.onBack} aria-label={t("mgmt.backToThread")}>
          <ArrowLeft size={14} />
          <span>{t("mgmt.backToThread")}</span>
        </Button>
        <div class="mgmt-header-title-group">
          <h1 class="mgmt-title">{props.title}</h1>
          <p class="mgmt-subtitle">{props.subtitle}</p>
        </div>
      </div>
      <div class="mgmt-header-actions">
        {props.actions}
        <Show when={props.onRefresh}>
          <Button
            size="sm"
            variant="ghost"
            disabled={props.refreshing}
            onClick={props.onRefresh}
            aria-label={t("mgmt.refreshAria", { title: props.title })}
          >
            <RefreshCw size={13} />
            <span>{t("mgmt.refresh")}</span>
          </Button>
        </Show>
      </div>
    </header>
  );
}

// ============================================================================
// Plugins Management View
// ============================================================================

export function PluginsView(props: {
  store: MareStore;
  onBack: () => void;
  onOpenSlashPlugins: () => void;
}) {
  const [data, setData] = createSignal<PluginsListResult | null>(null);
  const [checks, setChecks] = createSignal<Record<string, PluginUpdateCheck>>({});
  const [loading, setLoading] = createSignal(false);
  const [checking, setChecking] = createSignal(false);
  const [actionBusy, setActionBusy] = createSignal<string | null>(null);
  const [failure, setFailure] = createSignal<{ kind: "denied" | "missing" | "error"; message: string } | null>(null);
  const [actionBanner, setActionBanner] = createSignal<{ level: "info" | "error"; text: string } | null>(null);
  const [installSpec, setInstallSpec] = createSignal("");
  const [confirmUninstall, setConfirmUninstall] = createSignal<string | null>(null);

  const hostLacksList = () => props.store.methodExplicitlyMissing("plugins.list");
  const canCheck = () => props.store.hasMethod("plugins.check");
  const canInstall = () => props.store.hasMethod("plugins.install");
  const canUpdate = () => props.store.hasMethod("plugins.update");
  const canUninstall = () => props.store.hasMethod("plugins.uninstall");

  const load = async () => {
    if (props.store.connectionState() !== "connected") return;
    if (hostLacksList()) {
      setFailure({
        kind: "missing",
        message: t("mgmt.pluginsListMissing"),
      });
      return;
    }
    setLoading(true);
    setFailure(null);
    try {
      const res = await props.store.listPlugins();
      setData(res);
    } catch (err) {
      setFailure(classifyRpcFailure(err));
    } finally {
      setLoading(false);
    }
  };

  createEffect(() => {
    if (props.store.connectionState() === "connected") {
      void load();
    }
  });

  const handleCheckUpdates = async () => {
    setChecking(true);
    setActionBanner(null);
    try {
      const res = await props.store.checkPluginUpdates();
      const map: Record<string, PluginUpdateCheck> = {};
      for (const item of res?.data ?? []) {
        map[item.name] = item;
      }
      setChecks(map);
    } catch (err) {
      const classified = classifyRpcFailure(err);
      setActionBanner({
        level: "error",
        text:
          classified.kind === "denied"
            ? t("mgmt.permissionDeniedPrefix", { message: classified.message })
            : classified.message,
      });
    } finally {
      setChecking(false);
    }
  };

  const summarizeActionResult = (verb: string, res: PluginsActionResult): string => {
    const logLines = res.log?.filter(Boolean) ?? [];
    if (res.reload?.notices?.length) {
      return `${verb}: ${res.reload.notices.join(" · ")}`;
    }
    return logLines[0]
      ? `${verb}: ${logLines[logLines.length - 1]}`
      : t("mgmt.actionComplete", { verb });
  };

  const runAction = async (key: string, verb: string, fn: () => Promise<PluginsActionResult>) => {
    setActionBusy(key);
    setActionBanner(null);
    setConfirmUninstall(null);
    try {
      const res = await fn();
      setActionBanner({ level: "info", text: summarizeActionResult(verb, res) });
      await load();
    } catch (err) {
      const classified = classifyRpcFailure(err);
      setActionBanner({
        level: "error",
        text:
          classified.kind === "denied"
            ? t("mgmt.permissionDeniedPrefix", { message: classified.message })
            : classified.message,
      });
    } finally {
      setActionBusy(null);
    }
  };

  return (
    <div class="mgmt-view" data-component="plugins-view">
      <ManagementHeader
        title={t("mgmt.pluginsTitle")}
        subtitle={t("mgmt.pluginsSubtitle")}
        onBack={props.onBack}
        onRefresh={() => void load()}
        refreshing={loading()}
        testId="plugins-header"
        actions={
          <Show when={!failure() || failure()!.kind !== "missing"}>
            <div class="flex items-center gap-1.5">
              <Show when={canCheck()}>
                <Button
                  size="sm"
                  disabled={checking() || loading()}
                  onClick={() => void handleCheckUpdates()}
                >
                  {checking() ? t("mgmt.checking") : t("mgmt.checkUpdates")}
                </Button>
              </Show>
              <Show when={canUpdate()}>
                <Button
                  size="sm"
                  disabled={Boolean(actionBusy()) || loading()}
                  onClick={() =>
                    void runAction("update-all", t("mgmt.verbUpdateAll"), () =>
                      props.store.updatePlugin(),
                    )
                  }
                >
                  {t("mgmt.updateAll")}
                </Button>
              </Show>
            </div>
          </Show>
        }
      />

      <Show when={actionBanner()}>
        {(banner) => (
          <div
            class={banner().level === "error" ? "mgmt-notice error" : "mgmt-banner"}
            data-component="plugins-action-banner"
            role={banner().level === "error" ? "alert" : undefined}
          >
            <Show when={banner().level === "error"}>
              <AlertTriangle size={14} class="text-destructive shrink-0 mt-0.5" />
            </Show>
            <span>{banner().text}</span>
          </div>
        )}
      </Show>

      <Switch>
        <Match when={failure()?.kind === "denied"}>
          <div class="mgmt-notice error" data-component="plugins-denied">
            <AlertTriangle size={15} class="shrink-0" />
            <div>
              <strong>{t("mgmt.pluginsDeniedTitle")}</strong>
              <p class="m-0 mt-1 text-[13px] opacity-90">{failure()!.message}</p>
            </div>
          </div>
        </Match>
        <Match when={failure()?.kind === "missing"}>
          <div class="mgmt-notice" data-component="plugins-unsupported">
            <Blocks size={15} class="shrink-0 text-muted-foreground" />
            <div class="flex flex-col gap-2">
              <div>
                <strong>{t("mgmt.pluginsUnsupportedTitle")}</strong>
                <p class="m-0 mt-1 text-[13px] text-muted-foreground">
                  {failure()!.message} {t("mgmt.pluginsUnsupportedSuffix")}
                </p>
              </div>
              <div>
                <Button size="sm" onClick={props.onOpenSlashPlugins}>
                  {t("mgmt.openPluginsDialog")}
                </Button>
              </div>
            </div>
          </div>
        </Match>
        <Match when={failure()?.kind === "error"}>
          <div class="mgmt-notice error">
            <AlertTriangle size={15} class="shrink-0" />
            <span>{failure()!.message}</span>
          </div>
        </Match>
        <Match when={true}>
          <Show when={canInstall()}>
            <form
              class="mgmt-install-bar"
              onSubmit={(e) => {
                e.preventDefault();
                const spec = installSpec().trim();
                if (!spec) return;
                void runAction("install", t("mgmt.verbInstall", { spec }), async () => {
                  const res = await props.store.installPlugin(spec, true);
                  setInstallSpec("");
                  return res;
                });
              }}
            >
              <input
                type="text"
                class="input"
                aria-label={t("mgmt.pluginSpecAria")}
                placeholder={t("mgmt.pluginSpecPlaceholder")}
                value={installSpec()}
                onInput={(e) => setInstallSpec(e.currentTarget.value)}
              />
              <Button
                type="submit"
                disabled={!installSpec().trim() || Boolean(actionBusy())}
              >
                {actionBusy() === "install" ? t("mgmt.installing") : t("mgmt.install")}
              </Button>
            </form>
          </Show>

          <Show when={(data()?.diagnostics?.length ?? 0) > 0}>
            <div class="mgmt-notice error" data-component="plugins-diagnostics">
              <AlertTriangle size={15} class="shrink-0" />
              <div class="flex flex-col gap-1">
                <strong>{t("mgmt.pluginDiagnostics", { count: data()!.diagnostics.length })}</strong>
                <For each={data()!.diagnostics}>
                  {(diag) => (
                    <div class="text-[12px]">
                      <span class="font-mono font-medium">{diag.plugin}</span>: {diag.message}
                    </div>
                  )}
                </For>
              </div>
            </div>
          </Show>

          <Show
            when={(data()?.data?.length ?? 0) > 0}
            fallback={
              <div class="mgmt-empty">
                {loading() ? t("mgmt.loadingPlugins") : t("mgmt.noPlugins")}
              </div>
            }
          >
            <div class="mgmt-card-list">
              <For each={data()!.data}>
                {(pkg) => {
                  const upd = () => checks()[pkg.name];
                  const providesSummary = () => {
                    const p = pkg.manifest?.provides;
                    if (!p) return [];
                    const parts: string[] = [];
                    if (p.tools?.length) parts.push(formatProvidesCount("tools", p.tools.length));
                    if (p.commands?.length) parts.push(formatProvidesCount("commands", p.commands.length));
                    if (p.skills?.length) parts.push(formatProvidesCount("skills", p.skills.length));
                    if (p.hooks?.length) parts.push(formatProvidesCount("hooks", p.hooks.length));
                    if (p.themes?.length) parts.push(formatProvidesCount("themes", p.themes.length));
                    if (p.mcp?.length) parts.push(formatProvidesCount("mcp", p.mcp.length));
                    return parts;
                  };
                  return (
                    <div class="mgmt-card" data-plugin-name={pkg.name}>
                      <div class="mgmt-card-top">
                        <div class="mgmt-card-title-row">
                          <span
                            class={`status-dot ${
                              pkg.problem
                                ? "dot-error"
                                : pkg.disabled
                                  ? "dot-denied"
                                  : "dot-completed"
                            }`}
                          />
                          <span class="mgmt-card-title">{pkg.display || pkg.name}</span>
                          <span class="mgmt-pill">{pkg.scope}</span>
                          <Show when={pkg.manifest?.version}>
                            {(ver) => <span class="mgmt-mono-meta">v{ver()}</span>}
                          </Show>
                          <Show when={pkg.commit}>
                            {(sha) => <span class="mgmt-mono-meta">{sha().slice(0, 7)}</span>}
                          </Show>
                          <Show when={pkg.dirty}>
                            <span class="mgmt-pill warn">{t("mgmt.dirty")}</span>
                          </Show>
                        </div>
                        <div class="mgmt-card-actions">
                          <Show when={upd()}>
                            {(u) => (
                              <span class={`mgmt-pill ${u().status === "outdated" ? "warn" : ""}`}>
                                {u().status === "outdated"
                                  ? t("mgmt.behindCount", { count: u().behind_count ?? 0 })
                                  : u().status.replace(/_/g, " ")}
                              </span>
                            )}
                          </Show>
                          <Show when={canUpdate() && !pkg.local}>
                            <Button
                              size="sm"
                              disabled={Boolean(actionBusy())}
                              onClick={() =>
                                void runAction(
                                  `upd:${pkg.name}`,
                                  t("mgmt.verbUpdate", { name: pkg.name }),
                                  () => props.store.updatePlugin(pkg.name, true),
                                )
                              }
                            >
                              {t("mgmt.update")}
                            </Button>
                          </Show>
                          <Show when={canUninstall() && pkg.scope !== "init.lua"}>
                            <Show
                              when={confirmUninstall() === pkg.name}
                              fallback={
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  disabled={Boolean(actionBusy())}
                                  aria-label={t("mgmt.uninstallAria", { name: pkg.name })}
                                  onClick={() => setConfirmUninstall(pkg.name)}
                                >
                                  <Trash2 size={12} />
                                  <span>{t("mgmt.uninstall")}</span>
                                </Button>
                              }
                            >
                              <div class="flex items-center gap-1">
                                <Button
                                  size="sm"
                                  variant="danger"
                                  disabled={Boolean(actionBusy())}
                                  onClick={() =>
                                    void runAction(
                                      `del:${pkg.name}`,
                                      t("mgmt.verbUninstall", { name: pkg.name }),
                                      () => props.store.uninstallPlugin(pkg.name, true),
                                    )
                                  }
                                >
                                  {t("mgmt.confirm")}
                                </Button>
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  onClick={() => setConfirmUninstall(null)}
                                >
                                  {t("mgmt.cancel")}
                                </Button>
                              </div>
                            </Show>
                          </Show>
                        </div>
                      </div>
                      <Show when={pkg.manifest?.description}>
                        {(desc) => <p class="mgmt-card-desc">{desc()}</p>}
                      </Show>
                      <Show when={pkg.problem}>
                        {(prob) => <div class="text-[12px] text-destructive mt-1">{prob()}</div>}
                      </Show>
                      <Show when={providesSummary().length > 0}>
                        <div class="mgmt-card-meta-row">
                          <For each={providesSummary()}>
                            {(item) => <span class="mgmt-mono-meta">{item}</span>}
                          </For>
                        </div>
                      </Show>
                    </div>
                  );
                }}
              </For>
            </div>
          </Show>
        </Match>
      </Switch>
    </div>
  );
}

// ============================================================================
// MCP Servers Management View
// ============================================================================

export function McpView(props: { store: MareStore; onBack: () => void }) {
  const [servers, setServers] = createSignal<McpServerStatus[]>([]);
  const [errors, setErrors] = createSignal<string[]>([]);
  const [loading, setLoading] = createSignal(false);
  const [failure, setFailure] = createSignal<{ kind: "denied" | "missing" | "error"; message: string } | null>(null);
  const [selectedServer, setSelectedServer] = createSignal<string | null>(null);
  const [detailTab, setDetailTab] = createSignal<"tools" | "resources" | "prompts">("tools");
  const [tools, setTools] = createSignal<McpToolInfo[]>([]);
  const [resources, setResources] = createSignal<McpResourceInfo[]>([]);
  const [templates, setTemplates] = createSignal<McpResourceInfo[]>([]);
  const [prompts, setPrompts] = createSignal<McpPromptInfo[]>([]);
  const [detailLoading, setDetailLoading] = createSignal(false);
  const [previewOutput, setPreviewOutput] = createSignal<{ title: string; body: string } | null>(null);
  const [actionBusy, setActionBusy] = createSignal<string | null>(null);
  const [actionError, setActionError] = createSignal<string | null>(null);

  const canConnect = () => props.store.hasMethod("mcp.connect");
  const canReconnect = () => props.store.hasMethod("mcp.reconnect");

  const loadServers = async () => {
    if (props.store.connectionState() !== "connected") return;
    if (props.store.methodExplicitlyMissing("mcp.list_servers")) {
      setFailure({ kind: "missing", message: t("mgmt.mcpListMissing") });
      return;
    }
    setLoading(true);
    setFailure(null);
    try {
      const res = await props.store.listMcpServers();
      const list = Array.isArray(res?.data) ? res.data : [];
      setServers(list);
      setErrors(Array.isArray(res?.errors) ? res.errors : []);
      if (!selectedServer() && list.length > 0) {
        setSelectedServer(list[0]!.name);
      }
    } catch (err) {
      setFailure(classifyRpcFailure(err));
    } finally {
      setLoading(false);
    }
  };

  const loadServerDetail = async (serverName: string) => {
    setDetailLoading(true);
    setPreviewOutput(null);
    setActionError(null);
    try {
      const [tRes, rRes, pRes] = await Promise.allSettled([
        props.store.listMcpTools(serverName),
        props.store.listMcpResources(serverName),
        props.store.listMcpPrompts(serverName),
      ]);
      if (selectedServer() !== serverName) return;
      setTools(tRes.status === "fulfilled" ? tRes.value : []);
      setResources(rRes.status === "fulfilled" ? rRes.value.data : []);
      setTemplates(rRes.status === "fulfilled" ? rRes.value.resource_templates : []);
      setPrompts(pRes.status === "fulfilled" ? pRes.value : []);
    } finally {
      if (selectedServer() === serverName) setDetailLoading(false);
    }
  };

  createEffect(() => {
    if (props.store.connectionState() === "connected") {
      void loadServers();
    }
  });

  createEffect(() => {
    const srv = selectedServer();
    if (srv && props.store.connectionState() === "connected") {
      void loadServerDetail(srv);
    }
  });

  const handleServerConnect = async (srv: McpServerStatus, mode: "connect" | "reconnect") => {
    setActionBusy(srv.name);
    setActionError(null);
    try {
      const next =
        mode === "reconnect"
          ? await props.store.reconnectMcpServer(srv.name)
          : await props.store.connectMcpServer(srv.name);
      setServers((prev) => prev.map((s) => (s.name === srv.name ? next : s)));
      if (selectedServer() === srv.name) {
        await loadServerDetail(srv.name);
      }
    } catch (err) {
      const classified = classifyRpcFailure(err);
      setActionError(
        classified.kind === "denied"
          ? t("mgmt.permissionDeniedPrefix", { message: classified.message })
          : classified.message,
      );
    } finally {
      setActionBusy(null);
    }
  };

  return (
    <div class="mgmt-view" data-component="mcp-view">
      <ManagementHeader
        title={t("mgmt.mcpTitle")}
        subtitle={t("mgmt.mcpSubtitle")}
        onBack={props.onBack}
        onRefresh={() => void loadServers()}
        refreshing={loading()}
        testId="mcp-header"
      />

      <div class="mgmt-banner">{t("mgmt.mcpBanner")}</div>

      <Show when={actionError()}>
        {(err) => <div class="mgmt-notice error">{err()}</div>}
      </Show>

      <Show when={errors().length > 0}>
        <div class="mgmt-notice error">
          <AlertTriangle size={15} class="shrink-0" />
          <div class="flex flex-col gap-1">
            <For each={errors()}>{(e) => <div class="text-[12px]">{e}</div>}</For>
          </div>
        </div>
      </Show>

      <Show
        when={!failure()}
        fallback={
          <div class={`mgmt-notice ${failure()!.kind === "missing" ? "" : "error"}`}>
            {failure()!.message}
          </div>
        }
      >
        <Show
          when={servers().length > 0}
          fallback={
            <div class="mgmt-empty">
              {loading() ? t("mgmt.loadingMcp") : t("mgmt.noMcp")}
            </div>
          }
        >
          <div class="mgmt-card-list">
            <For each={servers()}>
              {(srv) => {
                const isSelected = () => selectedServer() === srv.name;
                const isConnected = () => srv.state === "connected" || srv.state === "ready";
                const dotClass = () =>
                  isConnected()
                    ? "dot-completed"
                    : srv.state === "connecting" || srv.state === "starting"
                      ? "dot-running"
                      : srv.state === "error" || srv.state === "failed"
                        ? "dot-error"
                        : "dot-denied";
                return (
                  <div
                    class={`mgmt-card ${isSelected() ? "active" : ""}`}
                    data-mcp-server={srv.name}
                  >
                    <div class="mgmt-card-top">
                      <div class="mgmt-card-title-row">
                        <span class={`status-dot ${dotClass()}`} />
                        <Server size={13} class="text-muted-foreground shrink-0" />
                        <span class="mgmt-card-title">{srv.name}</span>
                        <span class="mgmt-pill">{formatStatusLabel(srv.state)}</span>
                        <Show when={srv.transport}>
                          {(tr) => <span class="mgmt-mono-meta">{tr()}</span>}
                        </Show>
                        <span class="mgmt-mono-meta tabular-nums">
                          {tCount(srv.tools, "mgmt.mcpToolsOne", "mgmt.mcpToolsOther")}
                        </span>
                      </div>
                      <div class="mgmt-card-actions">
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => setSelectedServer(srv.name)}
                        >
                          <Eye size={12} />
                          <span>{t("mgmt.inspect")}</span>
                        </Button>
                        <Show when={!isConnected() && canConnect()}>
                          <Button
                            size="sm"
                            disabled={actionBusy() === srv.name}
                            onClick={() => void handleServerConnect(srv, "connect")}
                          >
                            {t("mgmt.connect")}
                          </Button>
                        </Show>
                        <Show when={isConnected() && canReconnect()}>
                          <Button
                            size="sm"
                            disabled={actionBusy() === srv.name}
                            onClick={() => void handleServerConnect(srv, "reconnect")}
                          >
                            {t("mgmt.reconnect")}
                          </Button>
                        </Show>
                      </div>
                    </div>
                    <Show when={srv.target}>
                      {(tgt) => <div class="mgmt-mono-meta truncate mt-1">{tgt()}</div>}
                    </Show>
                    <Show when={srv.error}>
                      {(err) => <div class="text-[12px] text-destructive mt-1">{err()}</div>}
                    </Show>
                    <Show when={srv.missing && srv.missing.length > 0}>
                      <div class="text-[12px] text-warning mt-1">
                        {t("mgmt.missingConfig", { items: srv.missing!.join(", ") })}
                      </div>
                    </Show>
                  </div>
                );
              }}
            </For>
          </div>

          <Show when={selectedServer()}>
            {(srvName) => (
              <section class="mgmt-detail-panel" data-component="mcp-server-detail">
                <div class="mgmt-detail-header">
                  <span class="font-mono text-[13px] font-medium">{srvName()}</span>
                  <div class="segmented-tabs">
                    <button
                      type="button"
                      class={`segmented-tab ${detailTab() === "tools" ? "active" : ""}`}
                      aria-selected={detailTab() === "tools"}
                      onClick={() => setDetailTab("tools")}
                    >
                      {t("mgmt.tabTools", { count: tools().length })}
                    </button>
                    <button
                      type="button"
                      class={`segmented-tab ${detailTab() === "resources" ? "active" : ""}`}
                      aria-selected={detailTab() === "resources"}
                      onClick={() => setDetailTab("resources")}
                    >
                      {t("mgmt.tabResources", { count: resources().length + templates().length })}
                    </button>
                    <button
                      type="button"
                      class={`segmented-tab ${detailTab() === "prompts" ? "active" : ""}`}
                      aria-selected={detailTab() === "prompts"}
                      onClick={() => setDetailTab("prompts")}
                    >
                      {t("mgmt.tabPrompts", { count: prompts().length })}
                    </button>
                  </div>
                </div>

                <Show
                  when={!detailLoading()}
                  fallback={<div class="mgmt-empty">{t("mgmt.inspectingServer", { name: srvName() })}</div>}
                >
                  <Switch>
                    <Match when={detailTab() === "tools"}>
                      <Show when={tools().length > 0} fallback={<div class="mgmt-empty">{t("mgmt.noToolsExposed")}</div>}>
                        <div class="mgmt-kv-list">
                          <For each={tools()}>
                            {(tool) => (
                              <div class="mgmt-kv-item">
                                <div class="flex items-center justify-between gap-2">
                                  <span class="font-mono text-[13px]">
                                    {tool.registered_name || tool.name}
                                  </span>
                                  <Show when={tool.tier}>
                                    <span class="mgmt-pill">{tool.tier}</span>
                                  </Show>
                                </div>
                                <Show when={tool.description}>
                                  <div class="text-[12px] text-muted-foreground">{tool.description}</div>
                                </Show>
                                <Show when={tool.schema_error}>
                                  <div class="text-[12px] text-destructive">{tool.schema_error}</div>
                                </Show>
                              </div>
                            )}
                          </For>
                        </div>
                      </Show>
                    </Match>

                    <Match when={detailTab() === "resources"}>
                      <Show
                        when={resources().length + templates().length > 0}
                        fallback={<div class="mgmt-empty">{t("mgmt.noResourcesExposed")}</div>}
                      >
                        <div class="mgmt-kv-list">
                          <For each={resources()}>
                            {(res) => (
                              <div class="mgmt-kv-item">
                                <div class="flex items-center justify-between gap-2">
                                  <span class="font-mono text-[13px] truncate">
                                    {res.title || res.name || res.uri}
                                  </span>
                                  <Show when={res.uri}>
                                    <Button
                                      size="sm"
                                      onClick={() => {
                                        void props.store
                                          .readMcpResource(srvName(), res.uri!)
                                          .then((out) => {
                                            const text = out.contents
                                              .map(
                                                (c) =>
                                                  c.text ??
                                                  (c.blob
                                                    ? t("mgmt.binaryResource", { mime: c.mimeType ?? "" })
                                                    : ""),
                                              )
                                              .filter(Boolean)
                                              .join("\n\n");
                                            setPreviewOutput({
                                              title: res.uri!,
                                              body: text || t("mgmt.emptyResource"),
                                            });
                                          })
                                          .catch((e) =>
                                            setActionError(e instanceof Error ? e.message : String(e)),
                                          );
                                      }}
                                    >
                                      {t("mgmt.read")}
                                    </Button>
                                  </Show>
                                </div>
                                <Show when={res.uri}>
                                  <div class="mgmt-mono-meta">{res.uri}</div>
                                </Show>
                              </div>
                            )}
                          </For>
                          <For each={templates()}>
                            {(tpl) => (
                              <div class="mgmt-kv-item">
                                <span class="font-mono text-[13px]">{tpl.title || tpl.name || tpl.uriTemplate}</span>
                                <span class="mgmt-mono-meta">{tpl.uriTemplate}</span>
                              </div>
                            )}
                          </For>
                        </div>
                      </Show>
                    </Match>

                    <Match when={detailTab() === "prompts"}>
                      <Show when={prompts().length > 0} fallback={<div class="mgmt-empty">{t("mgmt.noPromptsExposed")}</div>}>
                        <div class="mgmt-kv-list">
                          <For each={prompts()}>
                            {(prm) => (
                              <div class="mgmt-kv-item">
                                <div class="flex items-center justify-between gap-2">
                                  <span class="font-mono text-[13px]">{prm.title || prm.name}</span>
                                  <Show when={prm.name && !(prm.arguments ?? []).some((a) => a.required)}>
                                    <Button
                                      size="sm"
                                      onClick={() => {
                                        void props.store
                                          .getMcpPrompt(srvName(), prm.name!)
                                          .then((out) => {
                                            setPreviewOutput({
                                              title: t("mgmt.promptPreviewTitle", { name: prm.name! }),
                                              body: JSON.stringify(out, null, 2),
                                            });
                                          })
                                          .catch((e) =>
                                            setActionError(e instanceof Error ? e.message : String(e)),
                                          );
                                      }}
                                    >
                                      {t("mgmt.preview")}
                                    </Button>
                                  </Show>
                                </div>
                                <Show when={prm.description}>
                                  <div class="text-[12px] text-muted-foreground">{prm.description}</div>
                                </Show>
                              </div>
                            )}
                          </For>
                        </div>
                      </Show>
                    </Match>
                  </Switch>

                  <Show when={previewOutput()}>
                    {(prev) => (
                      <div class="tool-section mt-3">
                        <div class="tool-section-label">{prev().title}</div>
                        <pre class="tool-pre">{prev().body}</pre>
                      </div>
                    )}
                  </Show>
                </Show>
              </section>
            )}
          </Show>
        </Show>
      </Show>
    </div>
  );
}

// ============================================================================
// Settings & Runtime Options View
// ============================================================================

function formatOptionValue(v: unknown): string {
  if (v === undefined || v === null) return "";
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
}

type NormalizedOptionKind = "boolean" | "integer" | "number" | "string" | "json";

interface OptionTypeInfo {
  kind: NormalizedOptionKind;
  variants: NormalizedOptionKind[];
  nullable: boolean;
}

interface DraftOptionState {
  value: unknown;
  rawText?: string;
  error?: string;
  variant?: NormalizedOptionKind;
}

function optionKindLabel(kind: NormalizedOptionKind): string {
  switch (kind) {
    case "boolean":
      return t("mgmt.kindBoolean");
    case "integer":
      return t("mgmt.kindInteger");
    case "number":
      return t("mgmt.kindNumber");
    case "string":
      return t("mgmt.kindString");
    case "json":
      return t("mgmt.kindJson");
  }
}

function tokenToOptionKind(token: string): NormalizedOptionKind {
  if (token === "boolean" || token === "bool") return "boolean";
  if (token === "integer" || token === "int") return "integer";
  if (token === "number" || token === "float") return "number";
  if (
    token === "object" ||
    token === "table" ||
    token === "array" ||
    token === "json" ||
    token.endsWith("[]") ||
    token.startsWith("array<") ||
    token.startsWith("record<")
  ) {
    return "json";
  }
  return "string";
}

function inferOptionKindFromValue(
  value: unknown,
  allowed: NormalizedOptionKind[],
): NormalizedOptionKind {
  if (typeof value === "boolean" && allowed.includes("boolean")) return "boolean";
  if (typeof value === "number") {
    if (Number.isInteger(value) && allowed.includes("integer")) return "integer";
    if (allowed.includes("number")) return "number";
  }
  if (value !== null && value !== undefined && typeof value === "object" && allowed.includes("json")) {
    return "json";
  }
  if (typeof value === "string" && allowed.includes("string")) return "string";
  return allowed[0] ?? "string";
}

function parseOptionTypeInfo(typeStr?: string, current?: unknown): OptionTypeInfo {
  if (!typeStr) {
    const inferred =
      typeof current === "boolean"
        ? "boolean"
        : typeof current === "number"
          ? Number.isInteger(current)
            ? "integer"
            : "number"
          : current !== null && current !== undefined && typeof current === "object"
            ? "json"
            : "string";
    return { kind: inferred, variants: [inferred], nullable: false };
  }
  const parts = typeStr
    .split("|")
    .map((p) => p.trim().toLowerCase())
    .filter(Boolean);
  const nullable = parts.includes("null") || parts.includes("nil");
  const variants: NormalizedOptionKind[] = [];
  for (const part of parts) {
    if (part === "null" || part === "nil") continue;
    const mapped = tokenToOptionKind(part);
    if (!variants.includes(mapped)) {
      variants.push(mapped);
    }
  }
  if (variants.length === 0) {
    const fallback = inferOptionKindFromValue(current, [
      "boolean",
      "integer",
      "number",
      "json",
      "string",
    ]);
    variants.push(fallback);
  }
  const kind = inferOptionKindFromValue(current, variants);
  return { kind, variants, nullable };
}

export function SettingsView(props: {
  store: MareStore;
  onBack: () => void;
  onPendingEditsChange?: (count: number) => void;
  onRegisterApi?: (api: { discardDrafts: () => void; pendingCount: () => number }) => void;
}) {
  const [described, setDescribed] = createSignal<ConfigDescribeResult | null>(null);
  const [draftEdits, setDraftEdits] = createSignal<Record<string, DraftOptionState>>({});
  const [filter, setFilter] = createSignal("");
  const [loading, setLoading] = createSignal(false);
  const [saving, setSaving] = createSignal(false);
  const [failure, setFailure] = createSignal<{ kind: "denied" | "missing" | "error"; message: string } | null>(null);
  const [saveBanner, setSaveBanner] = createSignal<{ level: "success" | "error" | "info"; text: string } | null>(null);
  const [notifyEnabled, setNotifyEnabled] = createSignal(
    readNotifyPreference() && notifyUnavailableReason() === null,
  );
  const [notifyReason, setNotifyReason] = createSignal<string | null>(null);
  const displayedNotifyReason = () => notifyReason() ?? notifyUnavailableReason();
  const followOptionLabel = () => {
    const hostSupported = supportedHostLocale();
    if (hostSupported) {
      return t("language.followHostKnown", { label: localeLabel(hostSupported) });
    }
    if (hostLocale()) {
      return t("language.followBrowser", { label: localeLabel(navigatorLocale()) });
    }
    return t("language.followHost");
  };
  const activeSessionId = createMemo(() => props.store.activeSession()?.session_id);
  let loadGen = 0;

  const toggleBrowserNotifications = () => {
    if (notifyEnabled()) {
      writeNotifyPreference(false);
      setNotifyEnabled(false);
      setNotifyReason(null);
      return;
    }
    void enableBrowserNotifications().then((res) => {
      setNotifyEnabled(res.enabled);
      setNotifyReason(res.reason);
    });
  };

  const canSetOptions = () =>
    Boolean(activeSessionId()) && props.store.hasMethod("options.set");

  const load = async (clearDrafts = false) => {
    if (props.store.connectionState() !== "connected") return;
    if (props.store.methodExplicitlyMissing("config.describe") && props.store.methodExplicitlyMissing("options.get")) {
      setFailure({ kind: "missing", message: t("mgmt.configMissing") });
      return;
    }
    const gen = ++loadGen;
    const sid = activeSessionId();
    const canGetOptions = Boolean(sid) && props.store.hasMethod("options.get");
    const canDescribeConfig = props.store.hasMethod("config.describe");
    setLoading(true);
    setFailure(null);
    if (clearDrafts) setDraftEdits({});
    try {
      const [cfgRes, optRes] = await Promise.allSettled([
        canDescribeConfig ? props.store.describeConfig() : Promise.resolve(null),
        canGetOptions ? props.store.getOptions(undefined, true) : Promise.resolve(null),
      ]);
      if (gen !== loadGen) return;
      const warnings = cfgRes.status === "fulfilled" ? (cfgRes.value?.warnings ?? []) : [];
      if (canGetOptions && optRes.status === "fulfilled" && optRes.value) {
        setDescribed({
          options: optRes.value as Record<string, OptionDescriptor>,
          warnings,
        });
      } else {
        if (cfgRes.status === "fulfilled" && cfgRes.value) {
          setDescribed(cfgRes.value);
        } else if (cfgRes.status === "rejected") {
          setFailure(classifyRpcFailure(cfgRes.reason));
        }
        if (optRes.status === "rejected" && cfgRes.status === "fulfilled") {
          setFailure(classifyRpcFailure(optRes.reason));
        }
      }
    } finally {
      if (gen === loadGen) {
        setLoading(false);
      }
    }
  };

  let prevLoadedSessionId: string | undefined;
  let hasLoadedSession = false;
  createEffect(() => {
    const sid = activeSessionId();
    if (props.store.connectionState() === "connected") {
      const sessionChanged = hasLoadedSession && sid !== prevLoadedSessionId;
      hasLoadedSession = true;
      prevLoadedSessionId = sid;
      untrack(() => {
        void load(sessionChanged);
      });
    }
  });

  createEffect(() => {
    props.onPendingEditsChange?.(pendingCount());
  });

  props.onRegisterApi?.({
    discardDrafts: () => setDraftEdits({}),
    pendingCount: () => pendingCount(),
  });

  const rowMap = createMemo(() => {
    const descMap = described()?.options ?? {};
    const map = new Map<
      string,
      { key: string; desc: OptionDescriptor; current: unknown; isSecret: boolean }
    >();
    for (const key of Object.keys(descMap)) {
      const desc: OptionDescriptor = descMap[key] ?? {};
      const current = desc.effective;
      const isSecret = Boolean(
        desc.redacted || desc.effective === "[REDACTED]" || current === "[REDACTED]",
      );
      map.set(key, { key, desc, current, isSecret });
    }
    return map;
  });

  const rowKeys = createMemo(() => {
    const q = filter().trim().toLowerCase();
    return Array.from(rowMap().values())
      .filter(
        (row) =>
          !q ||
          row.key.toLowerCase().includes(q) ||
          (row.desc.description ?? "").toLowerCase().includes(q),
      )
      .map((row) => row.key)
      .sort();
  });

  const pendingCount = () => Object.keys(draftEdits()).length;

  const applyEdits = async () => {
    const edits = draftEdits();
    const entries = Object.entries(edits);
    if (entries.length === 0) return;

    const firstInvalid = entries.find(([, st]) => Boolean(st.error));
    if (firstInvalid?.[1].error) {
      setSaveBanner({ level: "error", text: firstInvalid[1].error });
      return;
    }

    const payload: Record<string, unknown> = {};
    for (const [key, st] of entries) {
      payload[key] = st.value;
    }

    setSaving(true);
    setSaveBanner(null);
    try {
      const applied = await props.store.setOptions(payload, described()?.options);
      if (!applied) {
        setSaveBanner({ level: "info", text: t("mgmt.noWritableOverrides") });
        return;
      }
      setDraftEdits({});
      setSaveBanner({ level: "success", text: t("mgmt.appliedOverrides") });
      await load(true);
    } catch (err) {
      const classified = classifyRpcFailure(err);
      setSaveBanner({
        level: "error",
        text:
          classified.kind === "denied"
            ? t("mgmt.permissionDeniedPrefix", { message: classified.message })
            : classified.message,
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div class="mgmt-view" data-component="settings-view">
      <ManagementHeader
        title={t("mgmt.settingsTitle")}
        subtitle={t("mgmt.settingsSubtitle")}
        onBack={props.onBack}
        onRefresh={() => void load()}
        refreshing={loading()}
        testId="settings-header"
      />

      <div class="mgmt-banner">{t("mgmt.settingsBanner")}</div>

      <section class="flex flex-col gap-2" data-component="settings-browser-section">
        <h2 class="text-[13px] font-semibold text-foreground">{t("attention.thisBrowserHeading")}</h2>
        <div class="mgmt-card-list">
          <div class="mgmt-option-row" data-option-key="mare:web:locale">
            <div class="mgmt-option-info">
              <div class="text-[13px] font-medium text-foreground">
                {t("language.label")}
              </div>
              <div class="text-[12px] text-muted-foreground mt-0.5">
                {t("language.description")}
              </div>
            </div>
            <div class="mgmt-option-control">
              <select
                class="input input-sm"
                aria-label={t("language.label")}
                value={localeOverride() ?? ""}
                onChange={(e) => {
                  const val = e.currentTarget.value;
                  setLocaleOverride(val === "" ? null : (val as SupportedLocale));
                }}
              >
                <option value="">{followOptionLabel()}</option>
                <option value="en">{t("language.optionEn")}</option>
                <option value="zh-CN">{t("language.optionZhCN")}</option>
                <option value="ja">{t("language.optionJa")}</option>
              </select>
            </div>
          </div>
          <div class="mgmt-option-row" data-option-key="mare:web:notify">
            <div class="mgmt-option-info">
              <div class="text-[13px] font-medium text-foreground">
                {t("attention.notifyToggleLabel")}
              </div>
              <div class="text-[12px] text-muted-foreground mt-0.5">
                {t("attention.notifyToggleDescription")}
              </div>
              <Show when={displayedNotifyReason()}>
                {(reason) => (
                  <div
                    class="text-[11px] text-muted-foreground mt-1"
                    data-component="notify-unavailable-reason"
                    role="status"
                  >
                    {reason()}
                  </div>
                )}
              </Show>
            </div>
            <div class="mgmt-option-control">
              <Button
                size="sm"
                variant={notifyEnabled() ? "primary" : "ghost"}
                aria-label={t("attention.notifyToggleLabel")}
                aria-pressed={notifyEnabled()}
                onClick={toggleBrowserNotifications}
              >
                {notifyEnabled() ? t("attention.notifyOn") : t("attention.notifyOff")}
              </Button>
            </div>
          </div>
        </div>
      </section>

      <Show when={(described()?.warnings?.length ?? 0) > 0}>
        <div class="mgmt-notice" data-component="settings-warnings" role="status">
          <AlertTriangle size={14} class="shrink-0 mt-0.5 text-warning" />
          <div class="flex flex-col gap-1">
            <For each={described()!.warnings!}>{(w) => <div>{w}</div>}</For>
          </div>
        </div>
      </Show>

      <Show when={saveBanner()}>
        {(banner) => (
          <div
            class={banner().level === "error" ? "mgmt-notice error" : "mgmt-banner"}
            data-component="settings-save-banner"
            role={banner().level === "error" ? "alert" : undefined}
          >
            <Switch>
              <Match when={banner().level === "error"}>
                <AlertTriangle size={14} class="text-destructive shrink-0 mt-0.5" />
              </Match>
              <Match when={banner().level === "success"}>
                <CheckCircle2 size={14} class="text-success shrink-0" />
              </Match>
            </Switch>
            <span>{banner().text}</span>
          </div>
        )}
      </Show>

      <Show when={failure()}>
        {(f) => <div class="mgmt-notice error">{f().message}</div>}
      </Show>

      <div class="sidebar-search-wrap" style={{ "max-width": "380px" }}>
        <span class="sidebar-search-icon" aria-hidden="true">
          <Search size={13} />
        </span>
        <input
          type="text"
          class="sidebar-search"
          aria-label={t("mgmt.filterSettingsAria")}
          placeholder={t("mgmt.filterSettingsPlaceholder")}
          value={filter()}
          onInput={(e) => setFilter(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              if (filter()) {
                setFilter("");
              } else {
                e.currentTarget.blur();
              }
            }
          }}
        />
      </div>

      <Show
        when={rowKeys().length > 0}
        fallback={
          <div class="mgmt-empty">
            {loading() ? t("mgmt.loadingConfig") : t("mgmt.noMatchingOptions")}
          </div>
        }
      >
        <div class="mgmt-card-list">
          <For each={rowKeys()}>
            {(key) => {
              const row = () =>
                rowMap().get(key) ?? {
                  key,
                  desc: {} as OptionDescriptor,
                  current: undefined,
                  isSecret: false,
                };
              const draft = () => draftEdits()[key];
              const effectiveVal = () =>
                key in draftEdits() ? draft()!.value : row().current;
              const typeInfo = () => parseOptionTypeInfo(row().desc.type ?? undefined, row().current);
              const activeKind = () => draft()?.variant ?? typeInfo().kind;
              const updateDraft = (next: DraftOptionState) => {
                if (row().isSecret) return;
                const current = row().current;
                setDraftEdits((prev) => {
                  const unchanged =
                    !next.error &&
                    (next.value === current ||
                      (typeof next.value === "object" &&
                        typeof current === "object" &&
                        next.value !== null &&
                        current !== null &&
                        JSON.stringify(next.value) === JSON.stringify(current)));
                  if (unchanged) {
                    const out = { ...prev };
                    delete out[key];
                    return out;
                  }
                  return { ...prev, [key]: next };
                });
              };
              const switchVariant = (nextKind: NormalizedOptionKind) => {
                const curVal = effectiveVal();
                if (nextKind === "boolean") {
                  updateDraft({
                    value: typeof curVal === "boolean" ? curVal : false,
                    variant: nextKind,
                  });
                } else if (nextKind === "string") {
                  const str = typeof curVal === "string" ? curVal : "";
                  updateDraft({ value: str, rawText: str, variant: nextKind });
                } else if (nextKind === "integer") {
                  if (typeof curVal === "number" && Number.isInteger(curVal)) {
                    updateDraft({ value: curVal, rawText: String(curVal), variant: nextKind });
                  } else {
                    updateDraft({
                      value: "",
                      rawText: "",
                      variant: nextKind,
                      error: t("mgmt.errRequiresInteger", { key }),
                    });
                  }
                } else if (nextKind === "number") {
                  if (typeof curVal === "number" && Number.isFinite(curVal)) {
                    updateDraft({ value: curVal, rawText: String(curVal), variant: nextKind });
                  } else {
                    updateDraft({
                      value: "",
                      rawText: "",
                      variant: nextKind,
                      error: t("mgmt.errRequiresNumber", { key }),
                    });
                  }
                } else {
                  if (curVal !== null && typeof curVal === "object") {
                    updateDraft({
                      value: curVal,
                      rawText: formatOptionValue(curVal),
                      variant: nextKind,
                    });
                  } else {
                    updateDraft({
                      value: "",
                      rawText: "",
                      variant: nextKind,
                      error: t("mgmt.errRequiresJson", { key }),
                    });
                  }
                }
              };
              const inputValue = () => {
                const st = draft();
                if (st && st.rawText !== undefined) return st.rawText;
                return formatOptionValue(effectiveVal());
              };
              return (
                <div class="mgmt-option-row" data-option-key={key}>
                  <div class="mgmt-option-info">
                    <div class="flex flex-wrap items-center gap-2">
                      <SlidersHorizontal size={12} class="text-dim-foreground shrink-0" />
                      <span class="font-mono text-[13px] font-medium text-foreground">{key}</span>
                      <Show when={row().desc.source?.layer}>
                        {(layer) => <span class="mgmt-pill">{layer()}</span>}
                      </Show>
                    </div>
                    <Show when={row().desc.description}>
                      {(desc) => <div class="text-[12px] text-muted-foreground mt-0.5">{desc()}</div>}
                    </Show>
                    <Show when={draft()?.error}>
                      {(err) => (
                        <div class="text-[11px] text-destructive mt-1" data-component="option-validation-error">
                          {err()}
                        </div>
                      )}
                    </Show>
                  </div>

                  <div class="mgmt-option-control">
                    <Show
                      when={!row().isSecret}
                      fallback={
                        <span class="mgmt-redacted-badge" data-component="redacted-option">
                          <Lock size={12} />
                          <span>{t("mgmt.redactedReadOnly")}</span>
                        </span>
                      }
                    >
                      <Show
                        when={canSetOptions()}
                        fallback={
                          <span class="mgmt-mono-meta">{formatOptionValue(effectiveVal()) || "—"}</span>
                        }
                      >
                        <div class="flex items-center gap-1.5">
                          <Show when={typeInfo().variants.length > 1}>
                            <select
                              class="input input-sm"
                              aria-label={t("mgmt.typeForAria", { key })}
                              value={activeKind()}
                              onChange={(e) =>
                                switchVariant(e.currentTarget.value as NormalizedOptionKind)
                              }
                            >
                              <For each={typeInfo().variants}>
                                {(v) => <option value={v}>{optionKindLabel(v)}</option>}
                              </For>
                            </select>
                          </Show>
                          <Switch
                            fallback={
                              <div class="flex items-center gap-1.5">
                                <input
                                  type="text"
                                  class="input input-sm mgmt-option-input"
                                  aria-label={t("mgmt.optionAria", { key })}
                                  placeholder={typeInfo().nullable && effectiveVal() === null ? "null" : undefined}
                                  value={inputValue()}
                                  onInput={(e) => {
                                    const raw = e.currentTarget.value;
                                    const kind = activeKind();
                                    const nullable = typeInfo().nullable;
                                    const trimmed = raw.trim();
                                    if (kind === "integer" || kind === "number") {
                                      if (trimmed === "") {
                                        if (nullable) {
                                          updateDraft({ value: null, rawText: raw, variant: kind });
                                        } else {
                                          updateDraft({
                                            value: raw,
                                            rawText: raw,
                                            variant: kind,
                                            error: t("mgmt.errRequiresType", { key, type: optionKindLabel(kind) }),
                                          });
                                        }
                                        return;
                                      }
                                      const num = Number(trimmed);
                                      const valid =
                                        kind === "integer"
                                          ? Number.isInteger(num) && /^-?\d+$/.test(trimmed)
                                          : Number.isFinite(num);
                                      updateDraft(
                                        valid
                                          ? { value: num, rawText: raw, variant: kind }
                                          : {
                                              value: raw,
                                              rawText: raw,
                                              variant: kind,
                                              error:
                                                kind === "integer"
                                                  ? t("mgmt.errMustBeInteger", { key })
                                                  : t("mgmt.errMustBeNumber", { key }),
                                            },
                                      );
                                      return;
                                    }
                                    if (kind === "json") {
                                      if (trimmed === "") {
                                        if (nullable) {
                                          updateDraft({ value: null, rawText: raw, variant: kind });
                                        } else {
                                          updateDraft({
                                            value: raw,
                                            rawText: raw,
                                            variant: kind,
                                            error: t("mgmt.errRequiresJson", { key }),
                                          });
                                        }
                                        return;
                                      }
                                      try {
                                        const parsed = JSON.parse(trimmed);
                                        if (parsed === null || typeof parsed !== "object") {
                                          updateDraft({
                                            value: raw,
                                            rawText: raw,
                                            variant: kind,
                                            error: t("mgmt.errMustBeJsonContainer", { key }),
                                          });
                                        } else {
                                          updateDraft({ value: parsed, rawText: raw, variant: kind });
                                        }
                                      } catch {
                                        updateDraft({
                                          value: raw,
                                          rawText: raw,
                                          variant: kind,
                                          error: t("mgmt.errRequiresJson", { key }),
                                        });
                                      }
                                      return;
                                    }
                                    updateDraft({ value: raw, rawText: raw, variant: kind });
                                  }}
                                />
                                <Show when={typeInfo().nullable && effectiveVal() !== null && effectiveVal() !== undefined}>
                                  <Button
                                    size="sm"
                                    variant="ghost"
                                    aria-label={t("mgmt.resetToNullAria", { key })}
                                    onClick={() => updateDraft({ value: null, rawText: "" })}
                                  >
                                    {t("mgmt.unset")}
                                  </Button>
                                </Show>
                              </div>
                            }
                          >
                            <Match when={activeKind() === "boolean"}>
                              <div class="flex items-center gap-1.5">
                                <Button
                                  size="sm"
                                  variant={effectiveVal() ? "primary" : "ghost"}
                                  aria-label={t("mgmt.toggleOptionAria", { key })}
                                  aria-pressed={Boolean(effectiveVal())}
                                  onClick={() =>
                                    updateDraft({
                                      value: !Boolean(effectiveVal()),
                                      variant: "boolean",
                                    })
                                  }
                                >
                                  {effectiveVal()
                                    ? t("mgmt.enabled")
                                    : effectiveVal() === null
                                      ? t("mgmt.unset")
                                      : t("mgmt.disabled")}
                                </Button>
                                <Show when={typeInfo().nullable && effectiveVal() !== null && effectiveVal() !== undefined}>
                                  <Button
                                    size="sm"
                                    variant="ghost"
                                    aria-label={t("mgmt.resetToNullAria", { key })}
                                    onClick={() => updateDraft({ value: null })}
                                  >
                                    {t("mgmt.unset")}
                                  </Button>
                                </Show>
                              </div>
                            </Match>
                          </Switch>
                        </div>
                      </Show>
                    </Show>
                  </div>
                </div>
              );
            }}
          </For>
        </div>
      </Show>

      <Show when={pendingCount() > 0 && canSetOptions()}>
        <div class="mgmt-save-bar" data-component="settings-save-bar">
          <span class="text-[13px] text-muted-foreground tabular-nums">
            {tCount(pendingCount(), "mgmt.unsavedOverridesOne", "mgmt.unsavedOverridesOther")}
          </span>
          <div class="flex items-center gap-2">
            <Button size="sm" variant="ghost" onClick={() => setDraftEdits({})}>
              {t("mgmt.discard")}
            </Button>
            <Button size="sm" variant="primary" disabled={saving()} onClick={() => void applyEdits()}>
              {saving() ? t("mgmt.applying") : t("mgmt.applyOverrides")}
            </Button>
          </div>
        </div>
      </Show>
    </div>
  );
}
