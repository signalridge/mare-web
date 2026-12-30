import {
  PanelSdkError,
  mountMarePanel,
  type MarePanelContext,
  type SanitizedThemeSnapshot,
} from "../../../src/index";

function applyThemeTokens(root: HTMLElement, theme: SanitizedThemeSnapshot | null): void {
  if (!theme) return;
  const panelBg = theme.styles.MarePanel?.bg ?? theme.styles.Normal?.bg;
  const textFg = theme.styles.MareText?.fg ?? theme.styles.Normal?.fg;
  const accentFg = theme.styles.MareAccent?.fg;
  const borderFg = theme.styles.MareBorder?.fg;

  root.dataset.themeAppearance = theme.appearance;
  root.dataset.themeRevision = String(theme.revision);
  if (panelBg) root.style.setProperty("--panel-bg", panelBg);
  if (textFg) root.style.setProperty("--panel-fg", textFg);
  if (accentFg) root.style.setProperty("--panel-accent", accentFg);
  if (borderFg) root.style.setProperty("--panel-border", borderFg);
}

export function renderFixturePanel(ctx: MarePanelContext, root: HTMLElement): () => void {
  root.replaceChildren();
  root.dataset.panelMounted = "true";
  root.dataset.panelPlugin = ctx.binding.plugin;
  root.dataset.panelId = ctx.binding.panel_id;
  root.dataset.panelScope = ctx.binding.scope;
  root.dataset.mountGeneration = ctx.binding.mount_generation;
  root.dataset.instanceId = ctx.binding.instance_id;
  if (ctx.binding.scope === "session") {
    root.dataset.sessionId = ctx.binding.session_id;
    root.dataset.sessionEpoch = ctx.binding.session_epoch;
  } else {
    delete root.dataset.sessionId;
    delete root.dataset.sessionEpoch;
  }
  delete root.dataset.panelDisposed;

  const card = document.createElement("div");
  card.className = "ci-panel-card";

  const heading = document.createElement("h2");
  heading.className = "ci-panel-title";
  heading.textContent = `${ctx.binding.plugin}/${ctx.binding.panel_id}`;

  const meta = document.createElement("div");
  meta.className = "ci-panel-meta";
  meta.textContent =
    ctx.binding.scope === "session"
      ? `scope=session · session=${ctx.binding.session_id} · epoch=${ctx.binding.session_epoch} · gen=${ctx.binding.mount_generation}`
      : `scope=host · gen=${ctx.binding.mount_generation}`;

  const themeBadge = document.createElement("div");
  themeBadge.className = "ci-panel-theme";
  themeBadge.setAttribute("data-testid", "panel-theme-badge");

  const updateThemeUi = (t: SanitizedThemeSnapshot | null) => {
    applyThemeTokens(root, t);
    themeBadge.textContent = t
      ? `theme=${t.appearance} rev=${t.revision}${t.styles.MareAccent?.fg ? ` accent=${t.styles.MareAccent.fg}` : ""}`
      : "theme=default";
  };
  updateThemeUi(ctx.theme);
  const stopTheme = ctx.onThemeChange(updateThemeUi);

  const localeBadge = document.createElement("div");
  localeBadge.className = "ci-panel-theme";
  localeBadge.setAttribute("data-testid", "panel-locale-badge");
  const updateLocaleUi = (loc: string) => {
    root.dataset.locale = loc;
    localeBadge.textContent = `locale=${loc}`;
  };
  updateLocaleUi(ctx.locale);
  const stopLocale = ctx.onLocaleChange(updateLocaleUi);

  const output = document.createElement("pre");
  output.className = "ci-panel-output";
  output.setAttribute("data-testid", "panel-rpc-output");
  output.textContent = "idle";

  const actions = document.createElement("div");
  actions.className = "ci-panel-actions";

  const callBtn = document.createElement("button");
  callBtn.type = "button";
  callBtn.setAttribute("data-testid", "panel-call-btn");
  callBtn.textContent = "Call RPC";
  callBtn.addEventListener("click", () => {
    const method = ctx.methods[0] ?? "usage.get";
    output.textContent = "calling...";
    void ctx
      .call(method, { fixture: true })
      .then((res) => {
        output.textContent = JSON.stringify(res);
      })
      .catch((err) => {
        const code = err instanceof PanelSdkError ? err.code : "error";
        output.textContent = `error:${code}:${err instanceof Error ? err.message : String(err)}`;
      });
  });

  const cancelBtn = document.createElement("button");
  cancelBtn.type = "button";
  cancelBtn.setAttribute("data-testid", "panel-cancel-btn");
  cancelBtn.textContent = "Slow + Cancel";
  let inflightController: AbortController | null = null;
  cancelBtn.addEventListener("click", () => {
    const method = ctx.methods[0] ?? "usage.get";
    inflightController?.abort();
    const ac = new AbortController();
    inflightController = ac;
    output.textContent = "calling-slow...";
    void ctx
      .call(method, { slow: true }, { signal: ac.signal })
      .then((res) => {
        output.textContent = JSON.stringify(res);
      })
      .catch((err) => {
        const code = err instanceof PanelSdkError ? err.code : "error";
        output.textContent = `error:${code}:${err instanceof Error ? err.message : String(err)}`;
      });
    setTimeout(() => ac.abort(), 30);
  });

  const focusBtn = document.createElement("button");
  focusBtn.type = "button";
  focusBtn.setAttribute("data-testid", "panel-release-focus-btn");
  focusBtn.textContent = "Release focus";
  focusBtn.addEventListener("click", () => {
    ctx.releaseFocus("escape");
  });

  const onKeyDown = (ev: KeyboardEvent) => {
    if (ev.key === "Escape") {
      ev.preventDefault();
      ctx.releaseFocus("escape");
    }
  };
  window.addEventListener("keydown", onKeyDown);

  actions.append(callBtn, cancelBtn, focusBtn);
  card.append(heading, meta, themeBadge, localeBadge, actions, output);
  root.appendChild(card);

  return () => {
    stopTheme();
    stopLocale();
    inflightController?.abort();
    window.removeEventListener("keydown", onKeyDown);
    root.dataset.panelDisposed = "true";
    delete root.dataset.panelMounted;
  };
}

if (typeof document !== "undefined" && typeof window !== "undefined" && window.location.hash.includes("mare_origin")) {
  const root = document.getElementById("panel-root") ?? document.body;
  void mountMarePanel((ctx) => renderFixturePanel(ctx, root)).catch((err) => {
    root.dataset.panelError = err instanceof PanelSdkError ? err.code : "mount_failed";
    root.textContent = err instanceof Error ? err.message : String(err);
  });
}
