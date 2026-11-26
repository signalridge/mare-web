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
 * so initial workspace bundle stays fast), with a Diagram / Source switcher and Copy action.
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
        mermaid.initialize({
          startOnLoad: false,
          securityLevel: "strict",
          theme: mode === "light" ? "default" : "dark",
          fontFamily: "var(--font-sans)",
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
        <span class="font-medium">mermaid</span>
        <div class="flex items-center gap-1.5">
          <Show when={svg()}>
            <Button
              size="sm"
              variant={viewMode() === "diagram" ? "primary" : "ghost"}
              onClick={() => setViewMode("diagram")}
            >
              Diagram
            </Button>
            <Button
              size="sm"
              variant={viewMode() === "source" ? "primary" : "ghost"}
              onClick={() => setViewMode("source")}
            >
              Source
            </Button>
          </Show>
          <Button size="sm" variant="ghost" onClick={copySource}>
            {copied() ? "Copied" : "Copy"}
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
