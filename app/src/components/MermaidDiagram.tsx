import { Check, Code2, Copy, Eye, Workflow } from "lucide-solid";
import { useThemeAppearance } from "@mare-web/node-renderer";
import { createEffect, createSignal, onCleanup, Show } from "solid-js";
import { Button } from "./ui/button";

let renderCounter = 0;

export interface MermaidDiagramProps {
  source: string;
  streaming?: boolean;
}

/**
 * Render Mermaid source into a real theme-synchronized SVG using `mermaid` (lazy-loaded
 * so initial workspace bundle stays fast), styled to match app dark/light palettes cleanly.
 */
export function MermaidDiagram(props: MermaidDiagramProps) {
  const appearance = useThemeAppearance();
  const [svg, setSvg] = createSignal<string | null>(null);
  const [renderError, setRenderError] = createSignal<string | null>(null);
  const [viewMode, setViewMode] = createSignal<"diagram" | "source">("diagram");
  const [copied, setCopied] = createSignal(false);

  createEffect(() => {
    const code = props.source.trim();
    const mode = appearance();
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
        mermaid.initialize({
          startOnLoad: false,
          securityLevel: "strict",
          theme: "base",
          themeVariables: isLight
            ? {
                background: "transparent",
                darkMode: false,
                fontFamily: "var(--font-sans)",
                fontSize: "13px",
                primaryColor: "#eef3ff",
                primaryTextColor: "#1b2238",
                primaryBorderColor: "#5b73f5",
                lineColor: "#5b73f5",
                secondaryColor: "#f5f7fc",
                secondaryBorderColor: "#cbd5e1",
                tertiaryColor: "#eef2f9",
                actorBkg: "#eef3ff",
                actorBorder: "#5b73f5",
                actorTextColor: "#1b2238",
                signalColor: "#475569",
                signalTextColor: "#1b2238",
                noteBkgColor: "#f8fafc",
                noteBorderColor: "#cbd5e1",
                edgeLabelBackground: "#ffffff",
              }
            : {
                background: "transparent",
                darkMode: true,
                fontFamily: "var(--font-sans)",
                fontSize: "13px",
                primaryColor: "#1a2035",
                primaryTextColor: "#eef2ff",
                primaryBorderColor: "#7aa2f7",
                lineColor: "#7aa2f7",
                secondaryColor: "#141828",
                secondaryBorderColor: "#2e3959",
                tertiaryColor: "#1f2640",
                actorBkg: "#1a2035",
                actorBorder: "#7aa2f7",
                actorTextColor: "#eef2ff",
                signalColor: "#93a4c8",
                signalTextColor: "#e2e8f0",
                noteBkgColor: "#1e253d",
                noteBorderColor: "#38466b",
                edgeLabelBackground: "#131726",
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

  const copySource = async () => {
    try {
      await navigator.clipboard?.writeText(props.source);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard may be restricted in headless contexts
    }
  };

  return (
    <div class="code-block mermaid-card" data-component="mermaid-diagram">
      <div class="code-block-header">
        <span class="inline-flex items-center gap-1.5 font-medium text-foreground">
          <Workflow size={13} class="text-primary" />
          <span>mermaid</span>
        </span>
        <div class="flex items-center gap-1.5">
          <Show when={svg()}>
            <Button
              size="sm"
              variant={viewMode() === "diagram" ? "primary" : "ghost"}
              onClick={() => setViewMode("diagram")}
            >
              <Eye size={12} />
              <span>Diagram</span>
            </Button>
            <Button
              size="sm"
              variant={viewMode() === "source" ? "primary" : "ghost"}
              onClick={() => setViewMode("source")}
            >
              <Code2 size={12} />
              <span>Source</span>
            </Button>
          </Show>
          <Button size="sm" variant="ghost" onClick={copySource}>
            {copied() ? <Check size={12} /> : <Copy size={12} />}
            <span>{copied() ? "Copied" : "Copy"}</span>
          </Button>
        </div>
      </div>

      <Show
        when={viewMode() === "diagram" && svg()}
        fallback={
          <div>
            <Show when={renderError()}>
              <div class="px-3 py-1.5 text-[13px] text-warning border-b border-border">
                Mermaid source shown ({renderError()})
              </div>
            </Show>
            <pre class="font-mono text-[13px] leading-relaxed p-3 m-0 overflow-x-auto">
              <code>{props.source}</code>
            </pre>
          </div>
        }
      >
        {(renderedSvg) => (
          <div class="mermaid-svg-stage" innerHTML={renderedSvg()} />
        )}
      </Show>
    </div>
  );
}
