import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import {
  buildWebBuildManifest,
  type WebBuildManifest,
} from "../../../../scripts/gen-web-build-manifest";

const FIXTURE_DIR = resolve(import.meta.dir);
const ENTRY_TS = join(FIXTURE_DIR, "src/main.ts");

export function renderCiFixturePanelHtml(bundledScript: string): string {
  const safeScript = bundledScript.replace(/<\/script/gi, "<\\/script");
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>CI Fixture Panel</title>
  <style>
    :root {
      color-scheme: dark light;
      --panel-bg: #141824;
      --panel-fg: #e2e8f0;
      --panel-accent: #7aa2f7;
      --panel-border: #2a3347;
    }
    html, body {
      margin: 0;
      padding: 0;
      background: var(--panel-bg);
      color: var(--panel-fg);
      font-family: ui-sans-serif, system-ui, sans-serif;
      font-size: 13px;
    }
    #panel-root {
      padding: 12px;
    }
    .ci-panel-card {
      border: 1px solid var(--panel-border);
      border-radius: 8px;
      padding: 12px;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .ci-panel-title {
      margin: 0;
      font-size: 14px;
      color: var(--panel-accent);
    }
    .ci-panel-meta, .ci-panel-theme {
      font-family: ui-monospace, monospace;
      font-size: 12px;
      opacity: 0.9;
    }
    .ci-panel-actions {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
    }
    button {
      background: transparent;
      color: inherit;
      border: 1px solid var(--panel-border);
      border-radius: 6px;
      padding: 4px 10px;
      cursor: pointer;
      font-size: 12px;
    }
    .ci-panel-output {
      margin: 0;
      padding: 8px;
      border-radius: 6px;
      border: 1px solid var(--panel-border);
      font-family: ui-monospace, monospace;
      font-size: 12px;
      white-space: pre-wrap;
      word-break: break-word;
    }
  </style>
</head>
<body>
  <div id="panel-root">Loading fixture panel…</div>
  <script>${safeScript}</script>
</body>
</html>
`;
}

export async function buildCiFixturePanelHtml(): Promise<string> {
  const res = await Bun.build({
    entrypoints: [ENTRY_TS],
    target: "browser",
    format: "iife",
    minify: false,
  });
  if (!res.success || res.outputs.length === 0) {
    const msgs = res.logs.map((l) => l.message).join("\n");
    throw new Error(`Failed to bundle CI fixture panel: ${msgs}`);
  }
  const bundledJs = await res.outputs[0]!.text();
  return renderCiFixturePanelHtml(bundledJs);
}

export async function buildCiFixturePanelDist(opts: {
  outDir: string;
  manifestPath?: string;
  sourceCommit?: string;
  releaseTag?: string;
}): Promise<{ htmlPath: string; html: string; manifest: WebBuildManifest }> {
  const html = await buildCiFixturePanelHtml();
  const htmlPath = join(opts.outDir, "panels/ci-fixture.html");
  mkdirSync(dirname(htmlPath), { recursive: true });
  writeFileSync(htmlPath, html, "utf8");

  const manifest = buildWebBuildManifest({
    distDir: opts.outDir,
    manifestPath: opts.manifestPath ?? join(dirname(opts.outDir), "web-build.json"),
    plugin: "ci-fixture-panel",
    sourceCommit: opts.sourceCommit,
    releaseTag: opts.releaseTag,
    write: Boolean(opts.manifestPath),
  });

  return { htmlPath, html, manifest };
}
