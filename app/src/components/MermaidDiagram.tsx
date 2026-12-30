import { Check, Code2, Copy, Eye, Workflow } from "lucide-solid";
import { copyCodeToClipboard, useThemeAppearance } from "@mare-web/node-renderer";
import { createEffect, createSignal, onCleanup, onMount, Show } from "solid-js";
import { t } from "../i18n";
import { createStableAnnouncement } from "../i18n/format";
import { Button } from "./ui/button";

let renderCounter = 0;

export interface MermaidDiagramProps {
  source: string;
  streaming?: boolean;
}

let colorCanvasCtx: CanvasRenderingContext2D | null = null;

function resolveCssVarColor(varName: string, fallback: string): string {
  if (typeof document === "undefined" || typeof getComputedStyle !== "function") {
    return fallback;
  }
  const probe = document.createElement("span");
  probe.style.color = `var(${varName})`;
  probe.style.position = "absolute";
  probe.style.visibility = "hidden";
  probe.style.pointerEvents = "none";
  document.body?.appendChild(probe);
  const raw = getComputedStyle(probe).color.trim();
  probe.remove();
  if (!raw) return fallback;
  if (/^#[0-9a-fA-F]{3,8}$/.test(raw)) return raw;

  if (!colorCanvasCtx && typeof document.createElement === "function") {
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    colorCanvasCtx = canvas.getContext("2d");
  }
  if (colorCanvasCtx) {
    try {
      colorCanvasCtx.clearRect(0, 0, 1, 1);
      colorCanvasCtx.fillStyle = fallback;
      colorCanvasCtx.fillStyle = raw;
      colorCanvasCtx.fillRect(0, 0, 1, 1);
      const data = colorCanvasCtx.getImageData(0, 0, 1, 1).data;
      const r = data[0] ?? 0;
      const g = data[1] ?? 0;
      const b = data[2] ?? 0;
      const a = data[3] ?? 255;
      if (a > 0) {
        return `#${[r, g, b].map((c) => c.toString(16).padStart(2, "0")).join("")}`;
      }
    } catch {
      // Fall through to fallback
    }
  }
  return fallback;
}

function readDomAppearance(fallback: "dark" | "light"): "dark" | "light" {
  if (typeof document === "undefined") return fallback;
  const attr = document.documentElement.dataset.mareAppearance;
  if (attr === "light" || attr === "dark") return attr;
  return fallback;
}

/**
 * Render Mermaid source into a live theme-synchronized SVG using `mermaid` (lazy-loaded
 * so initial workspace bundle stays fast), reading computed CSS variables dynamically.
 */
export function MermaidDiagram(props: MermaidDiagramProps) {
  const diagramId = `mare-mmd-${++renderCounter}`;
  const appearance = useThemeAppearance();
  const [domThemeTick, setDomThemeTick] = createSignal(0);
  const [svg, setSvg] = createSignal<string | null>(null);
  const [renderError, setRenderError] = createSignal<string | null>(null);
  const [viewMode, setViewMode] = createSignal<"diagram" | "source">("diagram");
  const [copied, setCopied] = createSignal(false);
  const copiedAnnouncement = createStableAnnouncement(
    () => (copied() ? "copied" : ""),
    () => (copied() ? t("mermaid.copiedAnnouncement") : ""),
  );
  let diagramTabRef: HTMLSpanElement | undefined;
  let sourceTabRef: HTMLSpanElement | undefined;

  onMount(() => {
    if (typeof MutationObserver === "undefined" || typeof document === "undefined") return;
    let watchedStyle: Element | null = null;
    const styleObserver = new MutationObserver(() => setDomThemeTick((t) => t + 1));
    const attachStyleObserver = () => {
      const styleEl = document.getElementById("mare-theme-styles");
      if (styleEl && styleEl !== watchedStyle) {
        styleObserver.disconnect();
        watchedStyle = styleEl;
        styleObserver.observe(styleEl, { childList: true, characterData: true, subtree: true });
        setDomThemeTick((t) => t + 1);
      }
    };
    attachStyleObserver();

    const docObserver = new MutationObserver(() => {
      setDomThemeTick((t) => t + 1);
    });
    docObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-mare-appearance"],
    });

    const headObserver = new MutationObserver(() => {
      attachStyleObserver();
    });
    if (document.head) {
      headObserver.observe(document.head, { childList: true });
    }

    onCleanup(() => {
      styleObserver.disconnect();
      docObserver.disconnect();
      headObserver.disconnect();
    });
  });

  createEffect(() => {
    const code = props.source.trim();
    const providerMode = appearance();
    void domThemeTick();
    const mode = readDomAppearance(providerMode);

    if (!code || props.streaming) {
      setSvg(null);
      setRenderError(null);
      return;
    }

    let cancelled = false;
    void (async () => {
      try {
        const mod = await import("mermaid");
        if (cancelled) return;
        const mermaid = mod.default;
        const isLight = mode === "light";

        const bgApp = resolveCssVarColor("--bg-app", isLight ? "#f7f8fa" : "#16191f");
        const bgSurface = resolveCssVarColor("--bg-surface", isLight ? "#fefefe" : "#1c2028");
        const bgElevated = resolveCssVarColor("--bg-elevated", isLight ? "#eff1f5" : "#242934");
        const textMain = resolveCssVarColor("--text", isLight ? "#1b2028" : "#e5e9f0");
        const textMuted = resolveCssVarColor("--text-muted", isLight ? "#4b5563" : "#9aa5b5");
        const accent = resolveCssVarColor("--accent", isLight ? "#0e7490" : "#38bdf8");
        const border = resolveCssVarColor("--border-strong", isLight ? "#cbd5e1" : "#3b4354");

        mermaid.initialize({
          startOnLoad: false,
          securityLevel: "strict",
          suppressErrorRendering: true,
          theme: "base",
          themeVariables: {
            background: "transparent",
            darkMode: !isLight,
            fontFamily: "var(--font-sans)",
            fontSize: "13px",
            textColor: textMain,
            mainBkg: bgElevated,
            nodeBorder: accent,
            primaryColor: bgElevated,
            primaryTextColor: textMain,
            primaryBorderColor: accent,
            lineColor: accent,
            secondaryColor: bgSurface,
            secondaryTextColor: textMain,
            secondaryBorderColor: border,
            tertiaryColor: bgApp,
            tertiaryTextColor: textMain,
            tertiaryBorderColor: border,
            actorBkg: bgElevated,
            actorBorder: accent,
            actorTextColor: textMain,
            signalColor: textMuted,
            signalTextColor: textMain,
            noteBkgColor: bgSurface,
            noteTextColor: textMain,
            noteBorderColor: border,
            edgeLabelBackground: bgSurface,
            labelTextColor: textMain,
            nodeTextColor: textMain,
            clusterBkg: bgSurface,
            clusterBorder: border,
          },
        });
        const id = `mare-mermaid-${++renderCounter}`;
        const out = await mermaid.render(id, code);
        if (cancelled) return;
        setSvg(out.svg);
        setRenderError(null);
      } catch (err) {
        if (cancelled) return;
        setSvg(null);
        setRenderError(err instanceof Error ? err.message : String(err));
      }
    })();

    onCleanup(() => {
      cancelled = true;
    });
  });

  const switchMode = (next: "diagram" | "source", moveFocus = false) => {
    setViewMode(next);
    if (moveFocus) {
      queueMicrotask(() => {
        if (next === "diagram") diagramTabRef?.focus();
        else sourceTabRef?.focus();
      });
    }
  };

  return (
    <div class="code-block mermaid-card" data-component="mermaid-diagram">
      <div class="code-block-header">
        <span class="inline-flex items-center gap-1.5 font-medium text-foreground">
          <Workflow size={13} class="text-muted-foreground" aria-hidden="true" />
          <span>mermaid</span>
        </span>
        <div class="flex items-center gap-2">
          <Show when={svg()}>
            <div class="segmented-tabs" role="tablist" aria-label={t("mermaid.viewModeAria")}>
              <span
                ref={diagramTabRef}
                id={`${diagramId}-tab-diagram`}
                role="tab"
                tabIndex={viewMode() === "diagram" ? 0 : -1}
                aria-selected={viewMode() === "diagram"}
                aria-controls={`${diagramId}-panel`}
                class="segmented-tab"
                onClick={() => switchMode("diagram")}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    switchMode("diagram");
                  } else if (e.key === "ArrowRight" || e.key === "ArrowLeft" || e.key === "End") {
                    e.preventDefault();
                    switchMode("source", true);
                  }
                }}
              >
                <Eye size={12} aria-hidden="true" />
                <span>{t("mermaid.diagram")}</span>
              </span>
              <span
                ref={sourceTabRef}
                id={`${diagramId}-tab-source`}
                role="tab"
                tabIndex={viewMode() === "source" ? 0 : -1}
                aria-selected={viewMode() === "source"}
                aria-controls={`${diagramId}-panel`}
                class="segmented-tab"
                onClick={() => switchMode("source")}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    switchMode("source");
                  } else if (e.key === "ArrowRight" || e.key === "ArrowLeft" || e.key === "Home") {
                    e.preventDefault();
                    switchMode("diagram", true);
                  }
                }}
              >
                <Code2 size={12} aria-hidden="true" />
                <span>{t("mermaid.source")}</span>
              </span>
            </div>
          </Show>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => copyCodeToClipboard(() => props.source, setCopied)}
          >
            <span class="icon-crossfade" aria-hidden="true">
              <span class={`icon-crossfade-layer ${copied() ? "shown" : "hidden-state"}`}>
                <Check size={12} />
              </span>
              <span class={`icon-crossfade-layer ${copied() ? "hidden-state" : "shown"}`}>
                <Copy size={12} />
              </span>
            </span>
            <span>{copied() ? t("mermaid.copied") : t("mermaid.copy")}</span>
          </Button>
          <span class="sr-only" role="status" aria-live="polite">
            {copiedAnnouncement()}
          </span>
        </div>
      </div>

      <div
        id={`${diagramId}-panel`}
        role={svg() ? "tabpanel" : undefined}
        aria-labelledby={
          svg()
            ? viewMode() === "diagram"
              ? `${diagramId}-tab-diagram`
              : `${diagramId}-tab-source`
            : undefined
        }
      >
        <Show
          when={viewMode() === "diagram" && svg()}
          fallback={
            <div>
              <Show when={renderError()}>
                <div class="px-3 py-1.5 text-[13px] text-warning border-b border-border">
                  {t("mermaid.sourceShown", { error: renderError()! })}
                </div>
              </Show>
              <pre class="font-mono text-[13px] leading-relaxed p-3 m-0 overflow-x-auto">
                <code>{props.source}</code>
              </pre>
            </div>
          }
        >
          {(renderedSvg) => (
            <div
              class="mermaid-svg-stage"
              role="region"
              tabIndex={0}
              aria-label={t("mermaid.renderedAria")}
              innerHTML={renderedSvg()}
            />
          )}
        </Show>
      </div>
    </div>
  );
}
