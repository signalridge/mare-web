import {
  Command,
  FolderGit2,
  Moon,
  PanelLeft,
  PanelRight,
  RefreshCw,
  Search,
  Sun,
  X,
} from "lucide-solid";
import { batch, createEffect, createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { Portal } from "solid-js/web";
import {
  BidiLabel,
  BidiText,
  MareThemeProvider,
  NodeRendererLabelsProvider,
  resolveThemeAppearance,
  stripBidiControls,
  type NodeRendererLabels,
} from "@mare-web/node-renderer";
import { ApprovalCard } from "./components/ApprovalCard";
import { Composer } from "./components/Composer";
import { InspectorPane, type InspectorTab } from "./components/InspectorPane";
import { InteractionDialog } from "./components/InteractionDialog";
import { McpView, PluginsView, SettingsView } from "./components/ManagementViews";
import { MareLogoMark } from "./components/MareLogoMark";
import { PanelHost } from "./components/PanelHost";
import { PanelIcon, PanelMetadataBadges } from "./components/PanelProvenance";
import { resolvePanelProvenance } from "./lib/panel-helpers";
import { Sidebar, type StudioView } from "./components/Sidebar";
import { StatusBar } from "./components/StatusBar";
import { Timeline } from "./components/Timeline";
import { Button } from "./components/ui/button";
import {
  AppDialog,
  AppDialogBody,
  AppDialogDescription,
  AppDialogFooter,
  AppDialogHeader,
  AppDialogTitle,
} from "./components/ui/dialog";
import {
  type AggregatedFileChange,
  aggregateFileChangesFromTools,
  collectTimelineToolCalls,
  reconcileAggregatedFileChanges,
  sameToolCallList,
  summarizeFileChangeTotals,
} from "./components/tool-registry";
import { titleFor } from "./state/attention";
import { locale, t, tCount } from "./i18n";
import { createStableAnnouncement } from "./i18n/format";
import { hasOlder } from "./state/historyWindow";
import { resolveSessionDisplayTitle } from "./state/composerDrafts";
import { createMareStore, type MareStore, type ModelTargetScope } from "./state/store";
import { APPEARANCE_STORAGE_KEY } from "./state/storeHelpers";
import {
  focusElementSafely,
  isComposingKeyEvent,
  isUsableFocusElement,
  isWebAvailableCommand,
  workspaceBasename,
} from "./lib/utils";
import { CommandPalette, type PaletteItem } from "./surfaces/CommandPalette";
import { OverlaySurface } from "./surfaces/OverlaySurface";
import { measureViewport } from "./lib/viewport";
import { WidgetArea } from "./surfaces/WidgetArea";

const SHELL_THEME_STORAGE_KEY = "mare:shell-theme";

const LIGHT_PANEL_FALLBACK_STYLES = {
  Normal: { fg: "#141413", bg: "#ffffff" },
  MarePanel: { fg: "#141413", bg: "#f7f7f5" },
  MarePanelAlt: { fg: "#141413", bg: "#ededeb" },
  MareText: { fg: "#141413", bg: "#ffffff" },
  MareSurface: { bg: "#f7f7f5" },
  MareMuted: { fg: "#5c5b57" },
  MareDim: { fg: "#595954" },
  MareBorder: { fg: "#dcdcd8" },
  MareAccent: { fg: "#1d4ed8" },
  MareCodeBlock: { fg: "#141413", bg: "#f1f1ee" },
  MareSelection: { bg: "#e8eefc" },
  MarePrimary: { fg: "#1d4ed8" },
  MareSecondary: { fg: "#4f46e5" },
} as const;

const DARK_PANEL_FALLBACK_STYLES = {
  Normal: { fg: "#ededef", bg: "#0c0d0f" },
  MarePanel: { fg: "#ededef", bg: "#121417" },
  MarePanelAlt: { fg: "#ededef", bg: "#17191e" },
  MareText: { fg: "#ededef", bg: "#0c0d0f" },
  MareSurface: { bg: "#121417" },
  MareMuted: { fg: "#a8acb5" },
  MareDim: { fg: "#9a9ea8" },
  MareBorder: { fg: "#2a2d35" },
  MareAccent: { fg: "#60a5fa" },
  MareCodeBlock: { fg: "#ededef", bg: "#17191e" },
  MareSelection: { bg: "#1e293b" },
  MarePrimary: { fg: "#60a5fa" },
  MareSecondary: { fg: "#818cf8" },
} as const;

function readStoredAppearanceOverride(): "dark" | "light" | null {
  try {
    if (typeof localStorage !== "undefined") {
      const raw = localStorage.getItem(APPEARANCE_STORAGE_KEY);
      if (raw === "dark" || raw === "light") return raw;
    }
  } catch {
    // Ignore storage access failures
  }
  return null;
}

function readViewFromLocation(): StudioView {
  if (typeof window === "undefined") return "thread";
  const hash = window.location.hash.toLowerCase();
  if (hash === "#/plugins") return "plugins";
  if (hash === "#/mcp") return "mcp";
  if (hash === "#/settings") return "settings";
  return "thread";
}

function selectVisibleQueueItem<T extends { ownerSessionId?: string | null }>(
  items: T[],
  activeSid: string | null,
  isActiveResponder: boolean,
  getFallbackSid: (item: T) => string | null,
): T | undefined {
  if (items.length === 0) return undefined;
  const getOwner = (item: T) => {
    const raw = item.ownerSessionId ?? getFallbackSid(item);
    return typeof raw === "string" && raw.trim() ? raw.trim() : null;
  };
  if (activeSid) {
    const activeOwned = items.find((item) => getOwner(item) === activeSid);
    if (activeOwned) {
      return isActiveResponder ? activeOwned : undefined;
    }
    const backgroundOwned = items.find((item) => {
      const owner = getOwner(item);
      return owner !== null && owner !== activeSid;
    });
    if (backgroundOwned) {
      return backgroundOwned;
    }
  }
  return isActiveResponder ? items[0] : undefined;
}

function readStoredShellTheme(): "studio" | "tui" {
  try {
    if (typeof localStorage !== "undefined") {
      return localStorage.getItem(SHELL_THEME_STORAGE_KEY) === "tui" ? "tui" : "studio";
    }
  } catch {
    // Ignore storage access failures
  }
  return "studio";
}


export interface AppProps {
  store?: MareStore;
}

export function App(props: AppProps) {
  const store = props.store ?? createMareStore();
  const [isNarrowViewport, setIsNarrowViewport] = createSignal(
    typeof window !== "undefined" && window.innerWidth <= 760,
  );
  const [isCompactViewport, setIsCompactViewport] = createSignal(
    typeof window !== "undefined" && window.innerWidth <= 1024,
  );
  const narrowViewport = isNarrowViewport;
  const setNarrowViewport = setIsNarrowViewport;
  const [sidebarOpen, setSidebarOpen] = createSignal(!isNarrowViewport());
  const [inspectorOpen, setInspectorOpen] = createSignal(false);
  const [inspectorTab, setInspectorTab] = createSignal<InspectorTab>("changes");
  const [focusedInspectPath, setFocusedInspectPath] = createSignal<
    { path: string; seq: number } | undefined
  >(undefined);
  const [focusedSubagentId, setFocusedSubagentId] = createSignal<string | null>(null);
  const [activeView, setActiveView] = createSignal<StudioView>(readViewFromLocation());
  const [settingsPendingEdits, setSettingsPendingEdits] = createSignal(0);
  const [pendingViewExit, setPendingViewExit] = createSignal<{
    execute: () => void;
    cancel?: () => void;
    restoreFocusEl?: HTMLElement | null;
  } | null>(null);
  let unsavedSettingsRestoreEl: HTMLElement | null = null;
  const [searchOpen, setSearchOpen] = createSignal(false);
  const [tabHidden, setTabHidden] = createSignal(
    typeof document !== "undefined" && document.visibilityState === "hidden",
  );
  const [searchFocusSeq, setSearchFocusSeq] = createSignal(0);
  const [paletteOpen, setPaletteOpen] = createSignal(false);
  const [statusDialogOpen, setStatusDialogOpen] = createSignal(false);
  const [sidebarDialogOpen, setSidebarDialogOpen] = createSignal(false);
  const [expandSignal, setExpandSignal] = createSignal({ seq: 0, expanded: false });
  const [renaming, setRenaming] = createSignal(false);
  const [renameDraft, setRenameDraft] = createSignal("");
  const [appearanceOverride, setAppearanceOverride] = createSignal<"dark" | "light" | null>(
    readStoredAppearanceOverride(),
  );
  const [systemPrefersLight, setSystemPrefersLight] = createSignal(
    typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-color-scheme: light)").matches,
  );
  const [shellTheme, setShellTheme] = createSignal<"studio" | "tui">(readStoredShellTheme());
  const [appearanceOverrideRev, setAppearanceOverrideRev] = createSignal(0);
  let prevThemeKeyForOverride: string | undefined;
  createEffect(() => {
    const t = store.theme();
    if (!t) return;
    const key = `${t.active ?? ""}\0${t.appearance ?? ""}\0${t.preference ?? ""}`;
    if (prevThemeKeyForOverride !== undefined && prevThemeKeyForOverride !== key) {
      setAppearanceOverride(null);
      try {
        if (typeof localStorage !== "undefined") {
          localStorage.removeItem(APPEARANCE_STORAGE_KEY);
        }
      } catch {
        // Ignore storage access failures
      }
    }
    prevThemeKeyForOverride = key;
  });
  const [mainPanelTriggerEl, setMainPanelTriggerEl] = createSignal<HTMLElement | null>(null);
  const [selectedScope, setSelectedScope] = createSignal<ModelTargetScope>("global");

  createEffect(() => {
    if (typeof document !== "undefined") {
      document.documentElement.dataset.mareShellTheme = shellTheme();
    }
  });

  const toggleShellTheme = () => {
    const next = shellTheme() === "studio" ? "tui" : "studio";
    setShellTheme(next);
    try {
      if (typeof localStorage !== "undefined") {
        localStorage.setItem(SHELL_THEME_STORAGE_KEY, next);
      }
    } catch {
      // Ignore storage access failures
    }
  };

  const visibleApproval = createMemo(() =>
    selectVisibleQueueItem(
      store.pendingApprovals(),
      store.activeSession()?.session_id ?? null,
      store.uiResponder(),
      (a) => a.params.session_id ?? null,
    ),
  );
  const visibleDialog = createMemo(() =>
    selectVisibleQueueItem(
      store.pendingDialogs(),
      store.activeSession()?.session_id ?? null,
      store.uiResponder(),
      (d) =>
        "session_id" in d.params && typeof d.params.session_id === "string"
          ? d.params.session_id
          : null,
    ),
  );
  const userModalOpen = () =>
    paletteOpen() || statusDialogOpen() || sidebarDialogOpen() || Boolean(visibleDialog());
  const drawerCoveringElevated = () =>
    narrowViewport() &&
    (sidebarOpen() || inspectorOpen()) &&
    !store.overlay()?.open &&
    !visibleDialog();
  const elevatedApproval = () =>
    !userModalOpen() &&
    (Boolean(store.overlay()?.open) ||
      activeView() !== "thread" ||
      (narrowViewport() && (sidebarOpen() || inspectorOpen())));
  const desktopSidebarBesideElevated = () =>
    !narrowViewport() && sidebarOpen() && activeView() !== "thread" && !store.overlay()?.open;
  const activeFlagsAttr = createMemo(() => {
    const flags = store.flags();
    const active = Object.keys(flags).filter((k) => flags[k]);
    return active.length > 0 ? active.join(",") : undefined;
  });
  let mainColRef: HTMLDivElement | undefined;
  let topbarRef: HTMLElement | undefined;
  let workbenchCenterRef: HTMLDivElement | undefined;
  let approvalDockLayerRef: HTMLDivElement | undefined;
  let sidebarToggleRef: HTMLButtonElement | undefined;
  let inspectorToggleRef: HTMLButtonElement | undefined;
  let sessionTitleBtnRef: HTMLButtonElement | undefined;
  let renameInputRef: HTMLInputElement | undefined;
  let sidebarApi: { focusFirst: () => void; openArchived: () => void; clearFilter?: () => void } | undefined;
  let settingsApi: { discardDrafts: () => void; pendingCount: () => number } | undefined;
  let timelineApi: { scrollToBottom: () => void } | undefined;
  let statusTriggers: { openModel: () => void; openPermission: () => void } | undefined;
  let composerApi:
    | {
        focus: () => void;
        getDraft: () => string;
        setDraft: (value: string) => void;
        isEmpty?: () => boolean;
      }
    | undefined;
  const [composerApiReady, setComposerApiReady] = createSignal(false);
  let lastSyncedEditorRev = -1;

  const getComposerTextarea = () =>
    typeof document !== "undefined"
      ? document.querySelector<HTMLElement>("textarea.composer-textarea")
      : null;

  const focusComposerOrView = () => {
    if (activeView() === "thread") {
      if (composerApi) {
        composerApi.focus();
      } else {
        focusElementSafely(getComposerTextarea());
      }
      return;
    }
    const mgmtTarget =
      typeof document !== "undefined"
        ? document.querySelector<HTMLElement>(
            ".mgmt-scroll-wrap button, .mgmt-scroll-wrap input, .mgmt-scroll-wrap select, .mgmt-scroll-wrap textarea",
          )
        : null;
    if (!focusElementSafely(mgmtTarget)) {
      focusElementSafely(mainColRef);
    }
  };

  let hadVisibleApproval = false;
  createEffect(() => {
    const curApproval = visibleApproval();
    if (hadVisibleApproval && !curApproval && !userModalOpen() && !store.overlay()?.open) {
      queueMicrotask(() => {
        if (!visibleApproval() && !userModalOpen() && !store.overlay()?.open) {
          const active = typeof document !== "undefined" ? document.activeElement : null;
          if (!isUsableFocusElement(active)) {
            focusComposerOrView();
          }
        }
      });
    }
    hadVisibleApproval = Boolean(curApproval);
  });

  createEffect(() => {
    const ed = store.editorState();
    const activeSid = store.activeSession()?.session_id;
    const api = composerApiReady() ? composerApi : undefined;
    if (!ed) {
      lastSyncedEditorRev = -1;
      const localDraft = api?.getDraft() ?? "";
      if (localDraft.length > 0) {
        store.syncDraftText(localDraft);
      }
      return;
    }
    if (!api) return;
    if (
      ed.revision > 0 &&
      ed.revision !== lastSyncedEditorRev &&
      (!ed.session_id || ed.session_id === activeSid)
    ) {
      lastSyncedEditorRev = ed.revision;
      if (api.getDraft() !== ed.text) {
        api.setDraft(ed.text);
      }
      return;
    }
    if (ed.revision === 0 && ed.text === "") {
      const localDraft = api.getDraft();
      if (localDraft.length > 0) {
        store.syncDraftText(localDraft);
      }
    }
  });

  const resolvedAppearanceOverride = createMemo<"dark" | "light" | null>(() => {
    const manual = appearanceOverride();
    if (manual) return manual;
    const t = store.theme();
    if (systemPrefersLight() && (!t || t.preference === "auto")) {
      return "light";
    }
    return null;
  });

  const effectiveAppearance = createMemo<"dark" | "light">(() => {
    const manual = resolvedAppearanceOverride();
    if (manual) return manual;
    const t = store.theme();
    if (t) return resolveThemeAppearance(t);
    if (typeof document !== "undefined") {
      const attr = document.documentElement.dataset.mareAppearance;
      if (attr === "light" || attr === "dark") return attr;
    }
    return "dark";
  });

  const toggleAppearance = () => {
    const next = effectiveAppearance() === "dark" ? "light" : "dark";
    const baseRev = store.theme()?.revision ?? 0;
    try {
      if (typeof localStorage !== "undefined") {
        localStorage.setItem(APPEARANCE_STORAGE_KEY, next);
      }
    } catch {
      // Ignore storage access failures
    }
    batch(() => {
      setAppearanceOverrideRev((prev) => Math.max(prev, baseRev) + 1);
      setAppearanceOverride(next);
    });
  };

  const effectivePanelTheme = createMemo(() => {
    const base = store.theme();
    const eff = effectiveAppearance();
    const baseApp = base ? resolveThemeAppearance(base) : "dark";
    const manual = resolvedAppearanceOverride();
    if (!manual && eff === baseApp) return base;
    const rev = Math.max(base?.revision ?? 0, appearanceOverrideRev(), systemPrefersLight() ? 1 : 0);
    const styles =
      eff === baseApp && base?.styles
        ? base.styles
        : eff === "light"
          ? LIGHT_PANEL_FALLBACK_STYLES
          : DARK_PANEL_FALLBACK_STYLES;
    return {
      ...(base ?? {}),
      styles,
      appearance: eff,
      revision: rev,
    };
  });

  let prevNarrowSidebar = false;
  createEffect(() => {
    const active = sidebarOpen() && narrowViewport();
    if (active && !prevNarrowSidebar) {
      queueMicrotask(() => {
        const el = document.querySelector<HTMLElement>("#sessions-sidebar button, #sessions-sidebar input");
        el?.focus();
      });
    }
    prevNarrowSidebar = active;
  });

  let prevNarrowInspector = false;
  createEffect(() => {
    const active = inspectorOpen() && narrowViewport();
    if (active && !prevNarrowInspector) {
      queueMicrotask(() => {
        const el = document.querySelector<HTMLElement>(
          "#workbench-inspector button, #workbench-inspector [role='tab']",
        );
        el?.focus();
      });
    }
    prevNarrowInspector = active;
  });

  createEffect(() => {
    const lock = narrowViewport() && (sidebarOpen() || inspectorOpen());
    if (topbarRef) topbarRef.inert = lock;
    if (workbenchCenterRef) workbenchCenterRef.inert = lock;
    if (approvalDockLayerRef) approvalDockLayerRef.inert = drawerCoveringElevated();
  });

  const syncHistoryForView = (view: StudioView, mode: "push" | "replace" = "push") => {
    if (typeof window === "undefined" || typeof window.history === "undefined") return;
    if (readViewFromLocation() === view) return;
    const baseUrl = `${window.location.pathname}${window.location.search}`;
    const targetUrl = view === "thread" ? baseUrl : `${baseUrl}#/${view}`;
    try {
      if (mode === "replace") {
        window.history.replaceState({ mareView: view }, "", targetUrl);
      } else {
        window.history.pushState({ mareView: view }, "", targetUrl);
      }
    } catch {
      // Ignore history restrictions in sandboxed environments
    }
  };

  const commitViewChange = (
    next: StudioView,
    after?: () => void,
    historyMode: "push" | "replace" = "push",
  ) => {
    setActiveView(next);
    if (next !== "settings") {
      setSettingsPendingEdits(0);
    }
    syncHistoryForView(next, historyMode);
    after?.();
  };

  const requestViewChange = (
    next: StudioView,
    after?: () => void,
    opts?: { historyMode?: "push" | "replace"; onCancel?: () => void },
  ) => {
    if (activeView() === "settings" && next !== "settings" && settingsPendingEdits() > 0) {
      const restoreFocusEl =
        typeof document !== "undefined" &&
        document.activeElement instanceof HTMLElement &&
        document.activeElement !== document.body
          ? document.activeElement
          : null;
      unsavedSettingsRestoreEl = restoreFocusEl;
      setPendingViewExit({
        execute: () => {
          settingsApi?.discardDrafts();
          setSettingsPendingEdits(0);
          commitViewChange(next, after, opts?.historyMode);
        },
        cancel: opts?.onCancel,
        restoreFocusEl,
      });
      return;
    }
    commitViewChange(next, after, opts?.historyMode);
  };

  createEffect(() => {
    if (typeof window === "undefined") return;
    if (activeView() !== "settings" || settingsPendingEdits() <= 0) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    onCleanup(() => window.removeEventListener("beforeunload", onBeforeUnload));
  });

  const closeSidebarIfNarrow = () => {
    if (isNarrowViewport()) {
      setSidebarOpen(false);
      queueMicrotask(() => sidebarToggleRef?.focus());
    }
  };

  const closeInspector = () => {
    setInspectorOpen(false);
    queueMicrotask(() => inspectorToggleRef?.focus());
  };

  const closeInspectorIfNarrow = () => {
    if (isNarrowViewport()) {
      closeInspector();
    }
  };

  const toggleSidebar = () => {
    const next = !sidebarOpen();
    setSidebarOpen(next);
    if (next && (narrowViewport() || isCompactViewport())) {
      setInspectorOpen(false);
      if (narrowViewport()) {
        queueMicrotask(() => sidebarApi?.focusFirst());
      }
    } else if (!next && narrowViewport()) {
      queueMicrotask(() => sidebarToggleRef?.focus());
    }
  };

  const toggleInspector = () => {
    setInspectorOpen((v) => {
      const next = !v;
      if (next && (narrowViewport() || isCompactViewport())) setSidebarOpen(false);
      return next;
    });
  };

  const openInspectorTab = (tab: InspectorTab) => {
    setInspectorTab(tab);
    setInspectorOpen(true);
    if (narrowViewport() || isCompactViewport()) setSidebarOpen(false);
  };

  const navigateView = (view: StudioView) => {
    requestViewChange(view, () => closeSidebarIfNarrow());
  };

  let pendingPeekTarget: { sessionId: string; subagentId: string } | null = null;
  const peekSubagent = (subagentId: string, parentSessionId?: string) => {
    requestViewChange("thread", () => {
      openInspectorTab("tasks");
      if (parentSessionId && parentSessionId !== store.activeSession()?.session_id) {
        pendingPeekTarget = { sessionId: parentSessionId, subagentId };
        setFocusedSubagentId(null);
        return;
      }
      pendingPeekTarget = null;
      setFocusedSubagentId(subagentId);
    });
  };

  let prevActiveSessionId: string | undefined;
  createEffect(() => {
    const sid = store.activeSession()?.session_id;
    if (sid === prevActiveSessionId) return;
    prevActiveSessionId = sid;
    if (pendingPeekTarget && sid === pendingPeekTarget.sessionId) {
      const targetSubId = pendingPeekTarget.subagentId;
      pendingPeekTarget = null;
      setFocusedSubagentId(targetSubId);
      return;
    }
    pendingPeekTarget = null;
    setFocusedSubagentId(null);
  });

  const hasInlineApproval = () =>
    !elevatedApproval() && Boolean(visibleApproval());

  // Shared with InspectorPane. Text deltas keep every tool view's identity, so the tool list
  // (and the Myers diffs behind file changes) only recompute when a tool actually changes.
  const activeThreadToolCalls = createMemo(() => collectTimelineToolCalls(store.timeline()), [], {
    equals: sameToolCallList,
  });
  const activeThreadFileChanges = createMemo<AggregatedFileChange[]>(
    (prev) =>
      reconcileAggregatedFileChanges(
        prev,
        aggregateFileChangesFromTools(activeThreadToolCalls(), store.activeSession()?.cwd),
      ),
    [],
  );
  const activeThreadDiffStats = createMemo(() =>
    summarizeFileChangeTotals(activeThreadFileChanges()),
  );

  const openInspectorChanges = (filePath?: string) => {
    requestViewChange("thread", () => {
      openInspectorTab("changes");
      if (filePath) {
        setFocusedInspectPath((prev) => ({ path: filePath, seq: (prev?.seq ?? 0) + 1 }));
      }
    });
  };

  const workspaceFilesFromTimeline = createMemo<string[]>(() => {
    const seen = new Set<string>();
    for (const tool of activeThreadToolCalls()) {
      const p =
        (typeof tool.details?.path === "string" ? tool.details.path : undefined) ??
        (typeof tool.arguments?.path === "string" ? tool.arguments.path : undefined);
      if (p) seen.add(p);
    }
    return Array.from(seen);
  });

  const inspectorActivityCount = createMemo(() => {
    let tasks = 0;
    let subagentTools = 0;
    for (const tool of activeThreadToolCalls()) {
      if (tool.name === "todo_write" && Array.isArray(tool.arguments?.todos)) {
        tasks = tool.arguments.todos.length;
      } else if (tool.name.startsWith("subagent")) {
        subagentTools += 1;
      }
    }
    return (
      activeThreadFileChanges().length +
      tasks +
      Math.max(store.subagents().length, subagentTools) +
      store.pendingApprovals().length
    );
  });

  const cycleModel = () => {
    const all = store.models();
    const pool = all.filter((m) => m.ready);
    const list = pool.length > 0 ? pool : all;
    if (list.length < 2) return;
    const curRef = store.currentModel()?.ref;
    const idx = curRef ? list.findIndex((m) => m.ref === curRef) : -1;
    const next = list[(idx + 1) % list.length];
    if (next) void store.selectModel(next.ref, selectedScope()).catch(() => {});
  };

  const stepEffort = (delta: -1 | 1) => {
    const efforts = store.currentModel()?.efforts ?? [];
    if (efforts.length === 0) {
      store.notify(t("app.noReasoningEffortNotice"), "info");
      return;
    }
    const cur = store.currentEffort();
    const idx = cur ? efforts.indexOf(cur) : 0;
    const nextIdx = Math.max(0, Math.min(efforts.length - 1, idx + delta));
    const next = efforts[nextIdx];
    if (next && next !== cur) void store.selectEffort(next, selectedScope()).catch(() => {});
  };

  const toggleExpandAll = () => {
    setExpandSignal((prev) => ({ seq: prev.seq + 1, expanded: !prev.expanded }));
  };

  const paletteItems = createMemo<PaletteItem[]>(() => {
    const items: PaletteItem[] = [
      {
        id: "action:new-session",
        category: "Action",
        title: t("palette.newSession"),
        searchText: "New session",
        shortcut: "Ctrl+Shift+O",
        run: () => {
          sidebarApi?.clearFilter?.();
          requestViewChange("thread", () => void store.createSession());
        },
      },
      {
        id: "action:toggle-sidebar",
        category: "Action",
        title: t("palette.toggleSidebar"),
        searchText: "Toggle sessions sidebar",
        shortcut: "Ctrl+B",
        run: () => toggleSidebar(),
      },
      {
        id: "action:toggle-inspector",
        category: "Action",
        title: t("palette.toggleInspector"),
        searchText: "Toggle workbench inspector",
        shortcut: "Ctrl+I",
        run: () => toggleInspector(),
      },
      {
        id: "action:inspector-changes",
        category: "Action",
        title: t("palette.inspectorChanges"),
        searchText: "Inspect modified files & diffs",
        run: () => openInspectorTab("changes"),
      },
      {
        id: "action:inspector-tasks",
        category: "Action",
        title: t("palette.inspectorTasks"),
        searchText: "Inspect tasks & subagents",
        run: () => openInspectorTab("tasks"),
      },
      {
        id: "action:inspector-runtime",
        category: "Action",
        title: t("palette.inspectorRuntime"),
        searchText: "Inspect runtime, rate limits & provenance",
        run: () => openInspectorTab("runtime"),
      },
      {
        id: "action:search-transcript",
        category: "Action",
        title: t("palette.searchTranscript"),
        searchText: "Search conversation transcript",
        shortcut: "Ctrl+F",
        run: () => openSearch(),
      },
      {
        id: "action:toggle-appearance",
        category: "Action",
        title:
          effectiveAppearance() === "dark"
            ? t("palette.switchToLight")
            : t("palette.switchToDark"),
        searchText:
          effectiveAppearance() === "dark"
            ? "Switch to light appearance"
            : "Switch to dark appearance",
        run: () => toggleAppearance(),
      },
      {
        id: "action:toggle-shell-theme",
        category: "Action",
        title:
          shellTheme() === "studio"
            ? t("palette.switchToTuiTheme")
            : t("palette.switchToStudioTheme"),
        searchText:
          shellTheme() === "studio"
            ? "Switch web shell to TUI theme"
            : "Switch web shell to Studio theme",
        run: () => toggleShellTheme(),
      },
      {
        id: "action:model-picker",
        category: "Action",
        title: t("palette.modelPicker"),
        searchText: "Select model & reasoning effort",
        shortcut: "Alt+P",
        run: () => statusTriggers?.openModel(),
      },
      {
        id: "action:cycle-model",
        category: "Action",
        title: t("palette.cycleModel"),
        searchText: "Cycle ready model",
        shortcut: "Alt+M",
        run: () => cycleModel(),
      },
      ...((store.currentModel()?.efforts?.length ?? 0) > 0
        ? [
            {
              id: "action:effort-up",
              category: "Action" as const,
              title: t("palette.effortUp"),
              searchText: "Raise reasoning effort",
              shortcut: "Alt+.",
              run: () => stepEffort(1),
            },
            {
              id: "action:effort-down",
              category: "Action" as const,
              title: t("palette.effortDown"),
              searchText: "Lower reasoning effort",
              shortcut: "Alt+,",
              run: () => stepEffort(-1),
            },
          ]
        : []),
      {
        id: "action:permission-picker",
        category: "Action",
        title: t("palette.permissionPicker"),
        searchText: "Switch permission preset",
        run: () => statusTriggers?.openPermission(),
      },
      {
        id: "action:toggle-expand",
        category: "Action",
        title: t("palette.toggleExpand"),
        searchText: "Expand / collapse reasoning & tool cards",
        shortcut: "Ctrl+O",
        run: () => toggleExpandAll(),
      },
      {
        id: "action:open-plugins",
        category: "Action",
        title: t("palette.openPlugins"),
        searchText: "Open Plugins manager",
        run: () => navigateView("plugins"),
      },
      {
        id: "action:open-mcp",
        category: "Action",
        title: t("palette.openMcp"),
        searchText: "Open MCP Servers",
        run: () => navigateView("mcp"),
      },
      {
        id: "action:open-settings",
        category: "Action",
        title: t("palette.openSettings"),
        searchText: "Open Settings & runtime options",
        run: () => navigateView("settings"),
      },
      {
        id: "action:focus-composer",
        category: "Action",
        title: t("palette.focusComposer"),
        searchText: "Focus message input",
        run: () => {
          requestViewChange("thread", () => queueMicrotask(() => composerApi?.focus()));
        },
      },
    ];
    if (store.busy()) {
      items.unshift({
        id: "action:cancel-turn",
        category: "Action",
        title: t("palette.cancelTurn"),
        searchText: "Cancel active turn",
        shortcut: "Esc",
        run: () => void store.cancelTurn(),
      });
    }
    for (const cmd of store.commands()) {
      if (!isWebAvailableCommand(cmd)) continue;
      items.push({
        id: `cmd:${cmd.name}`,
        category: "Command",
        title: `/${cmd.name}${cmd.args ? ` ${cmd.args}` : ""}`,
        subtitle: cmd.description,
        run: () => {
          if (cmd.args) {
            composerApi?.setDraft(`/${cmd.name} `);
          } else {
            void store.sendPrompt(`/${cmd.name}`, "prompt").catch(() => {});
          }
        },
      });
    }
    for (const panel of store.panels()) {
      items.push({
        id: `panel:${panel.plugin}:${panel.panel_id}`,
        category: "Panel",
        title: t("palette.openPanelTitle", { title: panel.title }),
        searchText: `Open panel: ${panel.title}`,
        subtitle: `${panel.plugin}/${panel.panel_id} · ${panel.scope} · ${panel.slot}${panel.ready ? "" : t("palette.panelUnavailableSuffix")}`,
        run: () => {
          if (panel.slot === "main") {
            requestViewChange("thread", () => {
              setMainPanelTriggerEl(null);
              openInspectorTab("runtime");
              store.openPanelInSlot(panel);
            });
            return;
          }
          setMainPanelTriggerEl(null);
          openInspectorTab("runtime");
          store.openPanelInSlot(panel);
        },
      });
    }
    for (const sess of store.sessions().slice(0, 12)) {
      items.push({
        id: `session:${sess.session_id}`,
        category: "Session",
        title: resolveSessionDisplayTitle(sess, store.sessionPreviews()),
        subtitle: `${stripBidiControls(sess.cwd)} · ${sess.session_id.slice(0, 8)}`,
        run: () => {
          requestViewChange("thread", () => {
            pendingPeekTarget = null;
            void store.switchSession(sess.session_id);
          });
        },
      });
    }
    if (store.activeSession()?.session_id) {
      items.push({
        id: "action:archive-session",
        category: "Action",
        title: t("palette.archiveSession"),
        searchText: "Archive current session",
        run: () => {
          const sid = store.activeSession()?.session_id;
          if (!sid) return;
          requestViewChange("thread", () => {
            pendingPeekTarget = null;
            void store.archiveSession(sid);
          });
        },
      });
    }
    items.push({
      id: "action:view-archived-sessions",
      category: "Action",
      title: t("palette.viewArchived"),
      searchText: "View archived sessions",
      run: () => {
        setSidebarOpen(true);
        sidebarApi?.openArchived();
      },
    });
    items.push(
      {
        id: "shortcut:palette",
        category: "Shortcut",
        title: t("palette.shortcutPalette"),
        searchText: "Command palette / shortcut help",
        shortcut: "Ctrl+K / ?",
        run: () => void setPaletteOpen(true),
      },
      {
        id: "shortcut:steer",
        category: "Shortcut",
        title: t("palette.shortcutSteer"),
        searchText: "Steer running turn (in composer)",
        shortcut: "Ctrl+S",
        run: () => composerApi?.focus(),
      },
      {
        id: "shortcut:followup",
        category: "Shortcut",
        title: t("palette.shortcutFollowup"),
        searchText: "Queue follow-up while running (in composer)",
        shortcut: "Alt+Enter",
        run: () => composerApi?.focus(),
      },
    );
    return items;
  });

  onMount(() => {
    store.start();
    const syncNarrow = () => {
      if (typeof window === "undefined") return;
      setIsNarrowViewport(window.innerWidth <= 760);
      setIsCompactViewport(window.innerWidth <= 1024);
    };
    const syncViewportNow = () => {
      syncNarrow();
      if (mainColRef) {
        void store.setViewportAndInvalidate(measureViewport(mainColRef));
      }
    };
    syncViewportNow();
    if (isCompactViewport() && sidebarOpen() && inspectorOpen()) {
      setInspectorOpen(false);
    }
    let resizeTimer: ReturnType<typeof setTimeout> | undefined;
    const scheduleViewportSync = () => {
      if (resizeTimer) clearTimeout(resizeTimer);
      resizeTimer = setTimeout(syncViewportNow, 150);
    };
    const onWindowResize = () => {
      const nowNarrow = window.innerWidth <= 760;
      const nowCompact = window.innerWidth <= 1024;
      const wasNarrow = narrowViewport();
      const wasCompact = isCompactViewport();
      if (nowNarrow !== wasNarrow) {
        setNarrowViewport(nowNarrow);
        if (nowNarrow) {
          setSidebarOpen(false);
          setInspectorOpen(false);
        }
      }
      if (nowCompact !== wasCompact) {
        setIsCompactViewport(nowCompact);
        if (nowCompact && sidebarOpen() && inspectorOpen()) {
          setInspectorOpen(false);
        }
      }
      scheduleViewportSync();
    };
    const colorSchemeMq =
      typeof window !== "undefined" && typeof window.matchMedia === "function"
        ? window.matchMedia("(prefers-color-scheme: light)")
        : null;
    const onColorSchemeChange = (ev: MediaQueryListEvent) => {
      setSystemPrefersLight(ev.matches);
    };
    colorSchemeMq?.addEventListener?.("change", onColorSchemeChange);
    const onLocationRouteChange = () => {
      const nextView = readViewFromLocation();
      if (nextView === activeView()) return;
      requestViewChange(nextView, undefined, {
        historyMode: "replace",
        onCancel: () => syncHistoryForView("settings", "push"),
      });
    };
    const observer =
      typeof ResizeObserver !== "undefined" && mainColRef
        ? new ResizeObserver(scheduleViewportSync)
        : null;
    if (observer && mainColRef) {
      observer.observe(mainColRef);
    }
    const onOnline = () => store.setNetworkAvailable(true);
    const onOffline = () => store.setNetworkAvailable(false);
    const onVisibility = () => {
      // Showing the tab means the user sees the finished turn; hiding it means they already did.
      store.dismissDoneAttention();
      setTabHidden(document.visibilityState === "hidden");
      if (document.visibilityState === "visible") {
        void store.probeOrReconnect();
      }
    };
    const onGlobalKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || isComposingKeyEvent(e)) return;
      const target = e.target instanceof Element ? e.target : null;
      const inTextInput = Boolean(
        target?.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""]'),
      );
      const hasApproval = Boolean(visibleApproval());
      const hasModal =
        Boolean(store.overlay()?.open) ||
        Boolean(visibleDialog()) ||
        statusDialogOpen() ||
        sidebarDialogOpen() ||
        Boolean(
          document.querySelector(
            '[role="dialog"][aria-modal="true"]:not([data-closed]), [role="alertdialog"][aria-modal="true"]:not([data-closed])',
          ),
        );
      const lower = e.key.toLowerCase();
      if ((e.metaKey || e.ctrlKey) && !e.altKey && lower === "k") {
        if (hasModal && !paletteOpen()) return;
        e.preventDefault();
        setPaletteOpen((v) => !v);
        return;
      }
      if (e.altKey && !e.ctrlKey && !e.metaKey && lower === "x") {
        if (paletteOpen()) {
          e.preventDefault();
          setPaletteOpen(false);
          return;
        }
        if (inTextInput || hasModal) return;
        e.preventDefault();
        setPaletteOpen(true);
        return;
      }
      if (paletteOpen()) return;
      if (e.key === "?" && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (inTextInput || hasModal) return;
        e.preventDefault();
        setPaletteOpen(true);
        return;
      }
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && lower === "b") {
        if (hasModal) return;
        e.preventDefault();
        toggleSidebar();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && lower === "i") {
        if (hasModal) return;
        e.preventDefault();
        toggleInspector();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && lower === "f") {
        if (hasModal) return;
        e.preventDefault();
        openSearch();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && !e.altKey && lower === "o") {
        if (hasModal) return;
        e.preventDefault();
        requestViewChange("thread", () => {
          sidebarApi?.clearFilter?.();
          void store.createSession();
        });
        return;
      }
      if (e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && lower === "o") {
        if (inTextInput || hasModal) return;
        e.preventDefault();
        toggleExpandAll();
        return;
      }
      if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
        if (hasModal) return;
        if (lower === "m") {
          e.preventDefault();
          cycleModel();
          return;
        }
        if (e.key === ",") {
          e.preventDefault();
          stepEffort(-1);
          return;
        }
        if (e.key === ".") {
          e.preventDefault();
          stepEffort(1);
          return;
        }
        if (lower === "p" && !inTextInput) {
          e.preventDefault();
          statusTriggers?.openModel();
          return;
        }
      }
      if (e.key === "Escape" && !hasModal) {
        const activeTarget =
          target ?? (document.activeElement instanceof Element ? document.activeElement : null);
        if (
          inspectorOpen() &&
          (isNarrowViewport() || Boolean(activeTarget?.closest("#workbench-inspector"))) &&
          !activeTarget?.closest(".approval-dock")
        ) {
          e.preventDefault();
          closeInspector();
          return;
        }
        if (sidebarOpen() && isNarrowViewport() && !activeTarget?.closest(".approval-dock")) {
          e.preventDefault();
          closeSidebarIfNarrow();
          return;
        }
        if (activeView() !== "thread" && !activeTarget?.closest(".approval-dock")) {
          e.preventDefault();
          requestViewChange("thread", () => queueMicrotask(() => focusComposerOrView()));
          return;
        }
        if (!hasApproval) {
          if (searchOpen()) {
            e.preventDefault();
            closeSearch(true);
            return;
          }
          if (store.busy()) {
            e.preventDefault();
            void store.cancelTurn();
            return;
          }
          const composerEmpty = composerApi?.isEmpty
            ? composerApi.isEmpty()
            : !store.editorState()?.text;
          if (
            !e.ctrlKey &&
            !e.metaKey &&
            !e.altKey &&
            !e.shiftKey &&
            !e.repeat &&
            (!inTextInput || Boolean(target?.closest(".composer-textarea"))) &&
            store.connectionState() === "connected" &&
            Boolean(store.activeSession()) &&
            !store.sessionLoading() &&
            store.uiResponder() &&
            composerEmpty
          ) {
            e.preventDefault();
            void store.callKeymap({ action: "interrupt" });
          }
        }
      }
    };
    window.addEventListener("resize", onWindowResize);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    window.addEventListener("keydown", onGlobalKeyDown);
    window.addEventListener("popstate", onLocationRouteChange);
    window.addEventListener("hashchange", onLocationRouteChange);
    document.addEventListener("visibilitychange", onVisibility);
    onCleanup(() => {
      if (resizeTimer) clearTimeout(resizeTimer);
      observer?.disconnect();
      colorSchemeMq?.removeEventListener?.("change", onColorSchemeChange);
      window.removeEventListener("resize", onWindowResize);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("keydown", onGlobalKeyDown);
      window.removeEventListener("popstate", onLocationRouteChange);
      window.removeEventListener("hashchange", onLocationRouteChange);
      document.removeEventListener("visibilitychange", onVisibility);
      if (!props.store) store.stop();
    });
  });

  const connLabel = () => {
    switch (store.connectionState()) {
      case "connected":
        return t("connection.connected");
      case "connecting":
        return t("connection.connecting");
      case "reconnecting":
        return t("connection.reconnecting");
      case "auth_required":
        return t("connection.authRequired");
      case "incompatible":
        return t("connection.incompatible");
      case "disconnected":
        return t("connection.disconnected");
    }
  };

  const sessionTitle = () => {
    const s = store.activeSession();
    return resolveSessionDisplayTitle(s, store.sessionPreviews());
  };

  const sessionTitleTooltip = () => {
    const s = store.activeSession();
    if (!s) return t("app.renameSessionTitle");
    return `${sessionTitle()} (${s.session_id.slice(0, 8)}) · ${stripBidiControls(s.cwd)}\n${t("app.renameSessionTooltip")}`;
  };

  const liveStatusAnnouncement = createStableAnnouncement(
    () =>
      store.busy()
        ? "working"
        : `${store.connectionState()}\u0000${store.activeSession()?.session_id ?? ""}\u0000${store.activeSession()?.name ?? ""}`,
    () =>
      store.busy() ? t("connection.assistantWorking") : `${connLabel()} · ${sessionTitle()}`,
  );

  const rendererLabels = createMemo<Partial<NodeRendererLabels>>(() => ({
    copy: t("renderer.copy"),
    copied: t("renderer.copied"),
    codeCopiedAnnouncement: t("renderer.codeCopiedAnnouncement"),
    codeBlockAria: t("renderer.codeBlockAria"),
    markReviewed: t("renderer.markReviewed"),
    diffLinesAria: t("renderer.diffLinesAria"),
    showAllLines: t("renderer.showAllLines"),
    showFewerLines: t("renderer.showFewerLines"),
    moreLinesOne: t("renderer.moreLinesOne"),
    moreLinesOther: t("renderer.moreLinesOther"),
    showMore: t("renderer.showMore"),
    omittedLinesOne: t("renderer.omittedLinesOne"),
    omittedLinesOther: t("renderer.omittedLinesOther"),
    checklistDone: t("renderer.checklistDone"),
    checklistActive: t("renderer.checklistActive"),
    checklistPending: t("renderer.checklistPending"),
    unsupportedNode: t("renderer.unsupportedNode"),
    imageFallback: t("renderer.imageFallback"),
    imageFallbackKeyed: t("renderer.imageFallbackKeyed"),
    imageAlt: t("renderer.imageAlt"),
    imageAltId: t("renderer.imageAltId"),
  }));

  createEffect(() => {
    store.setAttentionClickHandler((kind) => {
      if (kind === "needs_you") {
        const target = document.querySelector<HTMLElement>(
          '[data-component="approval-card"], [role="dialog"], [role="alertdialog"]',
        );
        if (!focusElementSafely(target)) {
          focusComposerOrView();
        }
        return;
      }
      if (activeView() !== "thread") {
        setActiveView("thread");
        queueMicrotask(() => timelineApi?.scrollToBottom());
        return;
      }
      timelineApi?.scrollToBottom();
    });
    onCleanup(() => {
      store.setAttentionClickHandler(null);
    });
  });

  createEffect(() => {
    if (typeof document === "undefined") return;
    const title = sessionTitle();
    const state = store.connectionState();
    // A hidden tab's title says when the session is waiting for the user or has finished a turn.
    const attention = tabHidden() ? store.attentionState().attention : null;
    document.title = state === "connected" ? titleFor(attention, title) : `${connLabel()} · ${title} · mare`;
  });

  let searchRestoreEl: HTMLElement | null = null;
  const openSearch = () => {
    if (!searchOpen()) {
      const active = document.activeElement;
      searchRestoreEl =
        isUsableFocusElement(active) && !active.closest('[data-component="command-palette"]')
          ? active
          : null;
    }
    setSearchOpen(true);
    setSearchFocusSeq((n) => n + 1);
  };

  const closeSearch = (restoreFocus = true) => {
    setSearchOpen(false);
    const target = searchRestoreEl;
    searchRestoreEl = null;
    if (!restoreFocus) return;
    queueMicrotask(() => {
      if (!focusElementSafely(target)) {
        focusComposerOrView();
      }
    });
  };

  let lastClearedFilterCreateSeq = 0;
  createEffect(() => {
    const seq = store.sessionCreatedSeq();
    if (seq <= lastClearedFilterCreateSeq) return;
    lastClearedFilterCreateSeq = seq;
    sidebarApi?.clearFilter?.();
  });

  let lastAutoFocusedCreateSeq = 0;
  createEffect(() => {
    const seq = store.sessionCreatedSeq();
    if (seq <= lastAutoFocusedCreateSeq) return;
    if (
      store.sessionLoading() ||
      paletteOpen() ||
      Boolean(store.overlay()?.open) ||
      store.pendingDialogs().length > 0 ||
      statusDialogOpen() ||
      sidebarDialogOpen() ||
      activeView() !== "thread" ||
      store.connectionState() !== "connected" ||
      !store.activeSession()
    ) {
      return;
    }
    lastAutoFocusedCreateSeq = seq;
    const focusComposer = () => composerApi?.focus();
    queueMicrotask(() => {
      if (typeof requestAnimationFrame === "function") {
        requestAnimationFrame(focusComposer);
      } else {
        focusComposer();
      }
    });
  });

  createEffect(() => {
    if (store.sessionLoading() && renaming()) {
      setRenaming(false);
    }
  });

  let renameSettled = false;

  const startRename = () => {
    const s = store.activeSession();
    if (!s || store.sessionLoading()) return;
    renameSettled = false;
    setRenameDraft(s.name ?? "");
    setRenaming(true);
    queueMicrotask(() => {
      renameInputRef?.focus();
      renameInputRef?.select();
    });
  };

  const cancelRename = () => {
    if (renameSettled) return;
    renameSettled = true;
    setRenaming(false);
    setRenameDraft("");
    queueMicrotask(() => sessionTitleBtnRef?.focus());
  };

  const commitRename = async (restoreFocus = false) => {
    if (renameSettled) return;
    renameSettled = true;
    const s = store.activeSession();
    setRenaming(false);
    if (restoreFocus) {
      queueMicrotask(() => sessionTitleBtnRef?.focus());
    }
    if (!s || store.sessionLoading()) return;
    const trimmed = renameDraft().trim();
    if (trimmed && trimmed !== s.name) {
      await store.renameSession(s.session_id, trimmed).catch(() => {});
    }
  };

  const isEmptyCanvas = () =>
    store.timeline().length === 0 && !store.sessionLoading() && !searchOpen();

  const hostStateAttr = () =>
    store.workingLabel() ? "working" : store.busy() ? "working" : (store.hostStatus()?.state ?? "idle");

  const overlayActive = () => Boolean(store.overlay()?.open && store.overlay()?.node != null);

  return (
    <MareThemeProvider theme={store.theme()} appearanceOverride={resolvedAppearanceOverride()}>
      <NodeRendererLabelsProvider labels={rendererLabels}>
      <div
        class="app-layout"
        data-component="mare-app"
        data-connection-state={store.connectionState()}
        data-sync-state={store.syncState()}
        data-busy={store.busy() ? "true" : "false"}
        data-host-state={hostStateAttr()}
        data-flags={activeFlagsAttr()}
        data-inspector-open={inspectorOpen() && !narrowViewport() ? "true" : undefined}
      >
        <a href="#main-timeline" class="skip-link">
          {t("app.skipToConversation")}
        </a>
        <a href="#composer-input" class="skip-link">
          {t("app.skipToComposer")}
        </a>
        <Show when={sidebarOpen() && isNarrowViewport()}>
          <div
            class="sidebar-backdrop"
            data-component="sidebar-backdrop"
            aria-hidden="true"
            onClick={closeSidebarIfNarrow}
          />
        </Show>
        <Show when={inspectorOpen() && isNarrowViewport()}>
          <div
            class="inspector-backdrop"
            data-component="inspector-backdrop"
            aria-hidden="true"
            onClick={closeInspectorIfNarrow}
          />
        </Show>
        <Sidebar
          open={sidebarOpen()}
          inert={overlayActive()}
          sessions={store.sessions()}
          sessionPreviews={store.sessionPreviews()}
          forkedSessionIds={store.forkedSessionIds()}
          archivedSessions={store.archivedSessions()}
          hasMoreArchived={store.hasMoreArchivedSessions()}
          loadingMoreArchived={store.loadingMoreArchivedSessions()}
          subagents={store.subagents()}
          activeSessionId={store.activeSession()?.session_id}
          activeThreadDiffStats={hasOlder(store.historyWindow()) ? undefined : activeThreadDiffStats()}
          focusedSubagentId={focusedSubagentId()}
          activeView={activeView()}
          onNavigateView={navigateView}
          hasMore={store.hasMoreSessions()}
          loadingMore={store.loadingMoreSessions()}
          creatingSession={store.creatingSession()}
          onSelect={(sid) => {
            requestViewChange("thread", () => {
              pendingPeekTarget = null;
              void store.switchSession(sid);
              closeSidebarIfNarrow();
            });
          }}
          onPeekSubagent={peekSubagent}
          onCreate={() => {
            requestViewChange("thread", () => {
              pendingPeekTarget = null;
              void store.createSession();
              closeSidebarIfNarrow();
            });
          }}
          onFork={(sid) => {
            requestViewChange("thread", () => {
              pendingPeekTarget = null;
              void store.forkSession(sid);
              closeSidebarIfNarrow();
            });
          }}
          onArchive={(sid) => void store.archiveSession(sid)}
          onUnarchive={(sid) => void store.unarchiveSession(sid)}
          onRefreshArchived={() => void store.refreshArchivedSessions()}
          onLoadMoreArchived={() => void store.loadMoreArchivedSessions()}
          onDelete={(sid) => void store.deleteSession(sid)}
          onLoadMore={() => void store.loadMoreSessions()}
          onToggleCollapse={() => {
            setSidebarOpen(false);
            queueMicrotask(() => sidebarToggleRef?.focus());
          }}
          onClose={closeSidebarIfNarrow}
          onDialogOpenChange={setSidebarDialogOpen}
          onRegisterApi={(api) => {
            sidebarApi = api;
          }}
        />

        <div ref={mainColRef} class="main-column" inert={overlayActive()}>
          <header ref={topbarRef} class="topbar">
            <div class="topbar-left">
              <Show when={!sidebarOpen() || isNarrowViewport()}>
                <button
                  ref={sidebarToggleRef}
                  type="button"
                  class="icon-btn btn-icon-sm"
                  onClick={toggleSidebar}
                  aria-label={t("app.toggleSidebar")}
                  aria-expanded={sidebarOpen()}
                  aria-controls="sessions-sidebar"
                  title={t("app.toggleSidebarTitle")}
                >
                  <PanelLeft size={16} aria-hidden="true" />
                </button>
              </Show>

              <Show when={!sidebarOpen()}>
                <span class="topbar-brand-pill">
                  <MareLogoMark size={16} />
                  <span>mare</span>
                </span>
                <span class="topbar-divider" aria-hidden="true" />
              </Show>

              <Show
                when={!renaming()}
                fallback={
                  <input
                    ref={(el) => {
                      renameInputRef = el;
                      queueMicrotask(() => {
                        el.focus();
                        el.select();
                      });
                    }}
                    type="text"
                    aria-label={t("app.renameSessionAria")}
                    class="sidebar-search"
                    style={{ width: "clamp(120px, 32vw, 220px)" }}
                    disabled={store.sessionLoading()}
                    value={renameDraft()}
                    onInput={(e) => setRenameDraft(e.currentTarget.value)}
                    onBlur={() => void commitRename(false)}
                    onKeyDown={(e) => {
                      if (isComposingKeyEvent(e)) return;
                      if (e.key === "Enter") {
                        e.preventDefault();
                        e.stopPropagation();
                        void commitRename(true);
                      }
                      if (e.key === "Escape") {
                        e.preventDefault();
                        e.stopPropagation();
                        cancelRename();
                      }
                    }}
                  />
                }
              >
                <button
                  ref={sessionTitleBtnRef}
                  type="button"
                  class="session-title-btn"
                  aria-label={t("app.sessionTitleRenameAria", { title: sessionTitle() })}
                  disabled={store.sessionLoading()}
                  onClick={startRename}
                  title={sessionTitleTooltip()}
                >
                  {sessionTitle()}
                </button>
              </Show>

              <Show when={store.activeSession()?.cwd}>
                {(cwd) => (
                  <span class="cwd-meta" title={stripBidiControls(cwd())}>
                    <FolderGit2 size={13} class="opacity-65 shrink-0" aria-hidden="true" />
                    <span class="cwd-meta-text"><BidiLabel text={workspaceBasename(cwd())} /></span>
                  </span>
                )}
              </Show>
            </div>

            <div class="topbar-right">
              <Show when={store.connectionState() === "connected" && store.syncState() === "syncing"}>
                <span class="conn-status-text">{t("connection.syncing")}</span>
              </Show>
              <Show when={store.connectionState() === "connected" && store.syncState() === "error"}>
                <span class="conn-status-text text-warning">{t("connection.syncError")}</span>
              </Show>
              <Show when={store.connectionState() !== "connected"}>
                <span class="conn-status-text" title={connLabel()}>
                  <span class={`status-dot dot-${store.connectionState()}`} aria-hidden="true" />
                  <span class="conn-status-label">{connLabel()}</span>
                </span>
                <button type="button" class="btn btn-sm" onClick={() => store.reconnect()}>
                  <RefreshCw size={13} aria-hidden="true" />
                  <span>{t("connection.reconnect")}</span>
                </button>
              </Show>

              <button
                type="button"
                class={`icon-btn btn-icon-sm ${searchOpen() ? "is-active" : ""}`}
                aria-label={t("app.searchTranscriptAria")}
                aria-pressed={searchOpen()}
                title={t("app.searchTranscriptTitle")}
                onClick={() => {
                  if (searchOpen()) closeSearch(true);
                  else openSearch();
                }}
              >
                <Search size={15} aria-hidden="true" />
              </button>

              <button
                type="button"
                class="icon-btn btn-icon-sm"
                aria-label={
                  effectiveAppearance() === "dark"
                    ? t("app.switchToLightAria")
                    : t("app.switchToDarkAria")
                }
                title={t("app.toggleAppearanceTitle")}
                onClick={toggleAppearance}
              >
                {effectiveAppearance() === "dark" ? (
                  <Sun size={15} aria-hidden="true" />
                ) : (
                  <Moon size={15} aria-hidden="true" />
                )}
              </button>

              <button
                type="button"
                class="icon-btn btn-icon-sm"
                aria-label={t("app.openPaletteAria")}
                title={t("app.openPaletteTitle")}
                onClick={() => setPaletteOpen(true)}
              >
                <Command size={15} aria-hidden="true" />
              </button>

              <button
                ref={inspectorToggleRef}
                type="button"
                class={`icon-btn btn-icon-sm ${inspectorOpen() ? "is-active" : ""}`}
                onClick={toggleInspector}
                aria-label={t("app.toggleInspectorAria")}
                aria-expanded={inspectorOpen()}
                aria-controls="workbench-inspector"
                title={t("app.toggleInspectorTitle")}
              >
                <PanelRight size={16} aria-hidden="true" />
                <Show when={inspectorActivityCount() > 0}>
                  <span class="inspector-badge" aria-hidden="true" />
                </Show>
              </button>
            </div>
          </header>

          <div class="workbench-body">
            <div
              ref={workbenchCenterRef}
              class={`workbench-center ${activeView() === "thread" && isEmptyCanvas() ? "is-empty" : ""}`}
            >
              <Show when={store.connectionState() === "auth_required"}>
                <div class="auth-banner" role="alert">
                  <div>
                    <strong>{t("connection.authBannerTitle")}</strong>{" "}
                    {t("connection.authBannerPrefix")} <code>mare web url</code>{" "}
                    {t("connection.authBannerMiddle")} <code>/?token=...</code>{" "}
                    {t("connection.authBannerSuffix")}
                  </div>
                  <button type="button" class="btn btn-sm" onClick={() => store.reconnect()}>
                    {t("connection.retry")}
                  </button>
                </div>
              </Show>

              <Show when={store.connectionState() === "incompatible"}>
                <div class="auth-banner" role="alert" data-component="version-banner">
                  <div>
                    <strong>{t("connection.incompatibleTitle")}</strong>{" "}
                    {t("connection.incompatiblePrefix") ? `${t("connection.incompatiblePrefix")} ` : ""}
                    <code>mare</code> {t("connection.incompatibleOr")} <code>mare-web</code>
                    {t("connection.incompatibleSuffix")}
                    <Show when={store.connectionDetail()}>
                      {" "}
                      <span style={{ color: "var(--text-muted)" }}>({store.connectionDetail()})</span>
                    </Show>
                  </div>
                  <button type="button" class="btn btn-sm" onClick={() => store.reconnect()}>
                    {t("connection.retry")}
                  </button>
                </div>
              </Show>

              <Show when={store.connectionState() === "disconnected" || store.connectionState() === "reconnecting"}>
                <div class="auth-banner" role="status">
                  <div>
                    {t("connection.lostPrefix", {
                      detail: store.connectionDetail() || t("connection.retryingAutomatically"),
                    })}{" "}
                    {t("connection.lostMakeSure") ? `${t("connection.lostMakeSure")} ` : ""}
                    <code>mare --web</code> {t("connection.lostOrRun")}{" "}
                    <code>mare web url</code>{" "}
                    {t("connection.lostReopenSuffix", { token: "/?token=..." })}
                  </div>
                  <button type="button" class="btn btn-sm" onClick={() => store.reconnect()}>
                    {t("connection.reconnectNow")}
                  </button>
                </div>
              </Show>

              <Show when={!store.uiResponder() && store.connectionState() === "connected"}>
                <div class="auth-banner" role="status" data-component="readonly-banner">
                  <div>
                    <strong>{t("connection.readonlyTitle")}</strong>{" "}
                    {t("connection.readonlyBody")}
                  </div>
                  <button
                    type="button"
                    class="btn btn-sm"
                    onClick={() => void store.reclaimUiResponder()}
                  >
                    {t("connection.takeControl")}
                  </button>
                </div>
              </Show>

              <Show
                when={activeView() === "thread"}
                fallback={
                  <div
                    class={`mgmt-scroll-wrap${elevatedApproval() && visibleApproval() ? " with-elevated-approval" : ""}`}
                  >
                    <Show when={activeView() === "plugins"}>
                      <PluginsView
                        store={store}
                        onBack={() => requestViewChange("thread")}
                        onOpenSlashPlugins={() => {
                          requestViewChange("thread", () => {
                            void store.sendPrompt("/plugins", "prompt");
                          });
                        }}
                      />
                    </Show>
                    <Show when={activeView() === "mcp"}>
                      <McpView store={store} onBack={() => requestViewChange("thread")} />
                    </Show>
                    <Show when={activeView() === "settings"}>
                      <SettingsView
                        store={store}
                        onBack={() => requestViewChange("thread")}
                        onPendingEditsChange={setSettingsPendingEdits}
                        onRegisterApi={(api) => {
                          settingsApi = api;
                        }}
                      />
                    </Show>
                  </div>
                }
              >
                <Show
                  when={store.selectedMainPanel()}
                  fallback={
                    <main id="main-timeline" class="timeline-main" aria-label={t("app.conversationLandmark")} tabIndex={-1}>
                      <Show when={store.timeline().length > 0}>
                        <h1 class="sr-only">{t("app.conversationHeading", { title: sessionTitle() })}</h1>
                      </Show>
                      <Timeline
                        entries={store.timeline()}
                        history={store.historyWindow()}
                        loadingAll={store.loadingAllHistory()}
                        onLoadOlder={() => void store.loadOlderHistory()}
                        onLoadAll={() => void store.loadAllHistory()}
                        loading={store.sessionLoading()}
                        busy={store.busy()}
                        workspaceCwd={store.activeSession()?.cwd}
                        widthCols={store.viewport().width ?? undefined}
                        presentations={store.markdownPresentations()}
                        onRequestPresentation={(docId, source) => void store.requestMarkdownPresentation(docId, source)}
                        onForkEntry={(itemId) => {
                          const sid = store.activeSession()?.session_id;
                          if (sid) void store.forkSession(sid, itemId);
                        }}
                        onRetryTurn={() => void store.sendPrompt("/retry", "prompt")}
                        onInspectChanges={openInspectorChanges}
                        subagents={store.subagents()}
                        onPeekSubagent={peekSubagent}
                        onSteerSubagent={(id, text) => store.steerSubagent(id, text)}
                        onCancelSubagent={(id) => store.cancelSubagent(id)}
                        hasPendingApproval={hasInlineApproval()}
                        searchOpen={searchOpen()}
                        searchFocusSeq={searchFocusSeq()}
                        onCloseSearch={() => closeSearch(true)}
                        expandSignal={expandSignal()}
                        onRegisterApi={(api) => {
                          timelineApi = api;
                        }}
                      />
                    </main>
                  }
                >
                  {(panel) => {
                    const prov = createMemo(() =>
                      resolvePanelProvenance(panel(), store.webAssets()),
                    );
                    return (
                      <section
                        class="main-panel-slot"
                        data-panel-slot="main"
                        aria-label={panel().title}
                      >
                        <div class="panel-slot-header main-panel-slot-header">
                          <div class="flex items-center gap-2 min-w-0">
                            <PanelIcon icon={panel().icon} size={15} />
                            <span class="text-[14px] font-semibold text-foreground truncate">
                              {panel().title}
                            </span>
                            <PanelMetadataBadges
                              panel={panel()}
                              provenance={prov()}
                              showSlot={false}
                            />
                          </div>
                          <button
                            type="button"
                            class="btn btn-sm"
                            data-action="close-main-panel"
                            onClick={() => {
                              const trig = mainPanelTriggerEl();
                              const launcherKey = `${panel().plugin}:${panel().panel_id}`;
                              store.closePanelSlot("main");
                              queueMicrotask(() => {
                                const liveTrig =
                                  trig && trig.isConnected
                                    ? trig
                                    : Array.from(
                                        document.querySelectorAll<HTMLElement>("[data-panel-launcher]"),
                                      ).find(
                                        (el) => el.getAttribute("data-panel-launcher") === launcherKey,
                                      );
                                if (liveTrig) {
                                  liveTrig.focus();
                                } else {
                                  composerApi?.focus();
                                }
                              });
                            }}
                          >
                            <X size={13} />
                            <span>{t("app.backToConversation")}</span>
                          </button>
                        </div>
                        <div class="main-panel-slot-body">
                          <PanelHost
                            panel={panel()}
                            sessionId={store.activeSession()?.session_id}
                            sessionEpoch={store.activeSession()?.session_epoch}
                            theme={effectivePanelTheme()}
                            locale={locale()}
                            connectionGeneration={store.connectionGeneration()}
                            triggerElement={mainPanelTriggerEl()}
                            openPanel={(p, sig) => store.openPanel(p, sig)}
                            callPanel={(instId, method, params, ctx, p) =>
                              store.callPanelMethod(instId, method, params, ctx, p)
                            }
                            closePanel={(instId, reason) => store.closePanel(instId, reason)}
                          />
                        </div>
                      </section>
                    );
                  }}
                </Show>

                <div class="sr-only" role="status" aria-live="polite" aria-atomic="true">
                  {liveStatusAnnouncement()}
                </div>

                <Show when={!elevatedApproval() && visibleApproval()}>
                  {(approval) => (
                    <ApprovalCard
                      approval={approval()}
                      queueCount={store.pendingApprovals().length}
                      sessions={store.sessions()}
                      activeSessionId={store.activeSession()?.session_id}
                      autoFocus={!userModalOpen() && !drawerCoveringElevated()}
                      onSwitchSession={(sid) => {
                        setActiveView("thread");
                        void store.switchSession(sid);
                      }}
                      onAnswer={(decision, amendment, reason) =>
                        store.answerApproval(approval().rpcId, decision, amendment, reason)
                      }
                    />
                  )}
                </Show>

                <footer class="composer-area">
                  <WidgetArea
                    slot="above-editor"
                    widgets={store.widgets()}
                    widthCols={store.viewport().width ?? undefined}
                  />
                  <Composer
                    sessionId={store.activeSession()?.session_id}
                    workspaceCwd={store.activeSession()?.cwd}
                    disabled={store.connectionState() !== "connected" || store.creatingSession()}
                    canSubmit={Boolean(store.activeSession()) && !store.sessionLoading()}
                    busy={store.busy()}
                    queue={store.queue()}
                    commands={store.commands()}
                    workspaceFiles={workspaceFilesFromTimeline()}
                    onListFiles={(dir) => store.listWorkspaceFiles(dir)}
                    onSearchFiles={
                      store.canSearchWorkspaceFiles()
                        ? (query) => store.searchWorkspaceFiles(query)
                        : undefined
                    }
                    editorConfig={store.editorConfig()}
                    editorHint={store.editorHint()}
                    onSend={(text, mode, attachments) => store.sendPrompt(text, mode, attachments)}
                    onCancel={() => void store.cancelTurn()}
                    onDeleteQueued={(id) => void store.deleteQueuedInput(id)}
                    onUpdateQueued={(id, opts) => store.updateQueuedInput(id, opts)}
                    canEditQueuedItem={store.canEditQueuedItem}
                    onInvalidatePromptRetry={store.invalidatePromptRetry}
                    onValidationError={(msg) => store.notify(msg, "error")}
                    onOpenHelp={() => setPaletteOpen(true)}
                    onDraftChange={(draft) => store.syncDraftText(draft)}
                    getSessionDraft={store.getComposerDraft}
                    saveSessionDraft={store.saveComposerDraft}
                    onRegisterApi={(api) => {
                      composerApi = api;
                      setComposerApiReady(true);
                    }}
                    renderToolbar={({ attachButton, sendControls }) => (
                      <StatusBar
                        variant="integrated"
                        leadingControl={attachButton}
                        trailingControl={sendControls}
                        model={store.currentModel()}
                        models={store.models()}
                        effort={store.currentEffort()}
                        modelScope={selectedScope()}
                        effortScope={selectedScope()}
                        onChangeModelScope={setSelectedScope}
                        usage={store.usage()}
                        permission={store.permission()}
                        permissionPresets={store.permissionPresets()}
                        statusSegments={store.statusSegments()}
                        hostStatus={store.hostStatus()}
                        busy={store.busy()}
                        workingLabel={store.workingLabel()}
                        workingDetail={store.workingDetail()}
                        canAnswerApprovals={store.capabilities().approvals && store.uiResponder()}
                        onSelectModel={(ref, target) => store.selectModel(ref, target ?? selectedScope())}
                        onSelectEffort={(eff, target) => store.selectEffort(eff, target ?? selectedScope())}
                        onSelectPermission={(preset) => store.selectPermissionPreset(preset)}
                        onDialogOpenChange={setStatusDialogOpen}
                        onOpenRuntime={() => openInspectorTab("runtime")}
                        onRegisterTriggers={(api) => {
                          statusTriggers = api;
                        }}
                      />
                    )}
                  />
                  <WidgetArea
                    slot="below-editor"
                    widgets={store.widgets()}
                    widthCols={store.viewport().width ?? undefined}
                  />
                </footer>
              </Show>
            </div>

            <InspectorPane
              open={inspectorOpen()}
              activeTab={inspectorTab()}
              onTabChange={setInspectorTab}
              onClose={closeInspector}
              focusFilePath={focusedInspectPath()}
              focusedSubagentId={focusedSubagentId()}
              onFocusSubagent={setFocusedSubagentId}
              sessions={store.sessions()}
              onSwitchSession={(sid) => {
                setActiveView("thread");
                setFocusedSubagentId(null);
                void store.switchSession(sid);
                closeInspectorIfNarrow();
              }}
              onFetchSubagentDetail={(id) => store.fetchSubagentDetail(id)}
              onSteerSubagent={(id, text) => store.steerSubagent(id, text)}
              onCancelSubagent={(id) => store.cancelSubagent(id)}
              entries={store.timeline()}
              history={store.historyWindow()}
              loadingAll={store.loadingAllHistory()}
              onLoadAll={() => void store.loadAllHistory()}
              toolCalls={activeThreadToolCalls()}
              fileChanges={activeThreadFileChanges()}
              subagents={store.subagents()}
              pendingApprovalsCount={store.pendingApprovals().length}
              usage={store.usage()}
              model={store.currentModel()}
              effort={store.currentEffort()}
              modelScope={store.modelScope()}
              effortScope={store.effortScope()}
              permission={store.permission()}
              uiResponder={store.uiResponder()}
              session={store.activeSession()}
              hostStatus={store.hostStatus()}
              serverInfo={store.serverInfo()}
              protocolVersion={store.protocolVersion()}
              panelsSupported={store.panelsSupported()}
              panelsError={store.panelsError()}
              panels={store.panels()}
              webAssets={store.webAssets()}
              activeMainPanel={store.activeMainPanel()}
              activeInspectorPanel={store.activeInspectorPanel()}
              selectedInspectorPanel={store.selectedInspectorPanel()}
              theme={effectivePanelTheme()}
              locale={locale()}
              connectionGeneration={store.connectionGeneration()}
              onOpenPanel={(panel, triggerEl) => {
                if (panel.slot === "main") {
                  setMainPanelTriggerEl(triggerEl ?? null);
                  setActiveView("thread");
                }
                store.openPanelInSlot(panel);
              }}
              onCloseMainPanel={() => store.closePanelSlot("main")}
              onCloseInspectorPanel={() => store.closePanelSlot("inspector")}
              onRefreshPanels={() => void store.refreshPanels()}
              openPanelRpc={(panel, sig) => store.openPanel(panel, sig)}
              callPanelRpc={(instId, method, params, ctx, p) =>
                store.callPanelMethod(instId, method, params, ctx, p)
              }
              closePanelRpc={(instId, reason) => store.closePanel(instId, reason)}
            />
          </div>
        </div>

        <OverlaySurface
          overlay={store.overlay()}
          activeSessionId={store.activeSession()?.session_id}
          widthCols={store.viewport().width ?? undefined}
          uiResponder={store.uiResponder()}
          keymapRevision={store.keymapRevision()}
          hasPendingApproval={Boolean(visibleApproval())}
          onClose={store.closeOverlay}
          onGetKeymap={(ctx) => store.getKeymap(ctx)}
          onCallKeymap={(opts) => store.callKeymap(opts)}
        />
        <Show when={elevatedApproval() && visibleApproval()}>
          {(approval) => (
            <Portal>
              <div
                ref={(el) => {
                  approvalDockLayerRef = el;
                  el.inert = drawerCoveringElevated();
                }}
                class={`approval-dock-layer${drawerCoveringElevated() ? " behind-drawer" : ""}${desktopSidebarBesideElevated() ? " desktop-sidebar-open" : ""}`}
                data-kb-top-layer=""
                inert={drawerCoveringElevated() || undefined}
              >
                <ApprovalCard
                  approval={approval()}
                  queueCount={store.pendingApprovals().length}
                  sessions={store.sessions()}
                  activeSessionId={store.activeSession()?.session_id}
                  autoFocus={!drawerCoveringElevated() && !userModalOpen()}
                  onSwitchSession={(sid) => {
                    setActiveView("thread");
                    void store.switchSession(sid);
                  }}
                  onAnswer={(decision, amendment, reason) =>
                    store.answerApproval(approval().rpcId, decision, amendment, reason)
                  }
                />
              </div>
            </Portal>
          )}
        </Show>
        <InteractionDialog
          dialog={visibleDialog()}
          sessions={store.sessions()}
          activeSessionId={store.activeSession()?.session_id ?? null}
          fallbackFocus={getComposerTextarea}
          onSwitchSession={(sid) => {
            setActiveView("thread");
            void store.switchSession(sid);
          }}
          onFetchSelectPreview={(sid, idx, tab, sessionId) =>
            store.fetchSelectPreview(sid, idx, tab, sessionId)
          }
        />

        <div
          class="toast-stack"
          role="region"
          aria-label={t("connection.notificationsRegion")}
          aria-live="polite"
        >
          <For each={store.toasts()}>
            {(toast) => (
              <div
                class={`toast-item ${toast.level}`}
                role={toast.level === "error" ? "alert" : "status"}
                onMouseEnter={() => store.pauseToast(toast.id)}
                onMouseLeave={() => store.resumeToast(toast.id)}
                onFocusIn={() => store.pauseToast(toast.id)}
                onFocusOut={() => store.resumeToast(toast.id)}
              >
                <span class="toast-text">
                  <BidiText
                    text={toast.i18n ? t(toast.i18n.key, toast.i18n.params) : toast.text}
                  />
                </span>
                <Show when={(toast.count ?? 1) > 1}>
                  <span
                    class="toast-count-badge"
                    aria-label={t("connection.repeatedTimes", { count: toast.count! })}
                  >
                    ×{toast.count}
                  </span>
                </Show>
                <button
                  type="button"
                  class="btn btn-ghost btn-sm btn-icon-sm toast-dismiss"
                  aria-label={t("connection.dismissNotification")}
                  onClick={() => {
                    store.dismissToast(toast.id);
                    queueMicrotask(() => {
                      const nextDismiss = document.querySelector<HTMLElement>(
                        ".toast-stack .toast-dismiss",
                      );
                      if (!focusElementSafely(nextDismiss)) {
                        focusComposerOrView();
                      }
                    });
                  }}
                >
                  <X size={13} aria-hidden="true" />
                </button>
              </div>
            )}
          </For>
          <Show when={store.toastOverflowCount() > 0}>
            <div class="toast-overflow-note" role="status">
              {t("connection.moreQueued", { count: store.toastOverflowCount() })}
            </div>
          </Show>
        </div>
        <AppDialog
          open={Boolean(pendingViewExit())}
          onOpenChange={(open) => {
            if (!open) {
              const p = pendingViewExit();
              const target = p?.restoreFocusEl ?? unsavedSettingsRestoreEl;
              setPendingViewExit(null);
              p?.cancel?.();
              queueMicrotask(() => {
                if (activeView() === "settings" && !isUsableFocusElement(document.activeElement)) {
                  if (!focusElementSafely(target)) focusComposerOrView();
                }
              });
            }
          }}
          fallbackFocus={() => unsavedSettingsRestoreEl}
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            const target = unsavedSettingsRestoreEl;
            unsavedSettingsRestoreEl = null;
            queueMicrotask(() => {
              if (activeView() === "settings") {
                if (!focusElementSafely(target)) focusComposerOrView();
              }
            });
          }}
          role="alertdialog"
          dataComponent="unsaved-settings-dialog"
        >
          <AppDialogHeader>
            <AppDialogTitle>{t("app.unsavedSettingsTitle")}</AppDialogTitle>
            <AppDialogDescription>
              {tCount(settingsPendingEdits(), "app.unsavedSettingsBodyOne", "app.unsavedSettingsBodyOther")}
            </AppDialogDescription>
          </AppDialogHeader>
          <AppDialogFooter>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                const p = pendingViewExit();
                const target = p?.restoreFocusEl ?? unsavedSettingsRestoreEl;
                setPendingViewExit(null);
                p?.cancel?.();
                queueMicrotask(() => {
                  if (activeView() === "settings") {
                    if (!focusElementSafely(target)) focusComposerOrView();
                  }
                });
              }}
            >
              {t("app.keepEditing")}
            </Button>
            <Button
              variant="danger"
              size="sm"
              onClick={() => {
                const p = pendingViewExit();
                unsavedSettingsRestoreEl = null;
                setPendingViewExit(null);
                p?.execute();
              }}
            >
              {t("app.discardChanges")}
            </Button>
          </AppDialogFooter>
        </AppDialog>
        <CommandPalette
          open={paletteOpen()}
          onClose={() => setPaletteOpen(false)}
          onRestoreFallback={focusComposerOrView}
          items={paletteItems()}
        />
      </div>
      </NodeRendererLabelsProvider>
    </MareThemeProvider>
  );
}
