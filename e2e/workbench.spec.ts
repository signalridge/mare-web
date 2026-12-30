import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Page } from "@playwright/test";
import type { WebSocket } from "ws";
import { buildCiFixturePanelHtml } from "../packages/panel-sdk/fixtures/ci-panel/build";
import { buildWebBuildManifest } from "../scripts/gen-web-build-manifest";
import {
  REPO_ROOT,
  attachBrowserErrorCollector,
  expect,
  inListOrder,
  scaleTimeout,
  startMareWebHarness,
  startMockWebUiServer,
  test,
  waitForConnected,
} from "./fixtures";

const w3PluginScript = `return {
  name = "w3-e2e-plugin",
  inject = { "commands" },
  apply = function(ctx)
    ctx.commands:register("w3-select", {
      description = "Open searchable select dialog",
      run = function()
        mare.ui.select({
          title = "Pick target branch",
          allow_search = true,
          items = {
            "main-branch",
            "feature-w3",
            "release-candidate",
            "staging-env",
            "canary-deploy",
            "hotfix-patch",
          },
        })
      end,
    })
    ctx.commands:register("w3-long-overlay", {
      description = "Open tall scrollable overlay",
      run = function()
        local lines = {}
        for i = 1, 60 do
          table.insert(lines, { type = "line", spans = { { type = "span", text = "Scrollable overlay item #" .. tostring(i) } } })
        end
        mare.ui.overlay({ title = "W3 Long Overlay", node = { type = "lines", lines = lines } })
      end,
    })
    ctx.commands:register("tree", {
      description = "Inspect conversation tree branches",
      run = function()
        mare.ui.notify("opened-tree", "info")
      end,
    })
    ctx.commands:register("retry", {
      description = "Retry branch from /tree checkpoint",
      run = function()
        mare.ui.notify("retried-turn", "info")
      end,
    })
    ctx.commands:register("mermaid", {
      description = "Render mermaid diagram",
      run = function()
      end,
    })
    ctx.commands:register("w3-burst6", {
      description = "Emit 6 sequential info toasts for FIFO testing",
      run = function()
        for i = 1, 6 do
          mare.ui.notify("burst toast " .. tostring(i), "info")
        end
      end,
    })
    ctx.commands:register("w3-burst8", {
      description = "Emit 8 sequential info toasts for FIFO testing",
      run = function()
        for i = 1, 8 do
          mare.ui.notify("fifo8 toast " .. tostring(i), "info")
        end
      end,
    })
  end,
}
`;

const LONG_NESTED_PATH =
  "src/deeply/nested/workspace/module_with_very_long_filename_to_verify_truncation.ts";
const LONG_UNBROKEN_TODO = "InvestigateContinuousIntegrationFailureWithoutSpacesInIdentifierName";

const fauxScript = [
  {
    reasoning: "Checking internal reasoningMatchToken inside reasoning trace before writing file.",
    text: "Applying nested module changes and running checks...",
    tool_calls: [
      {
        name: "write",
        arguments: {
          path: LONG_NESTED_PATH,
          content: "line1\nline2\nline3\n",
        },
      },
      {
        name: "edit",
        arguments: {
          path: LONG_NESTED_PATH,
          old_string: "line2",
          new_string: "line2-edited",
        },
      },
      {
        name: "edit",
        arguments: {
          path: LONG_NESTED_PATH,
          old_string: "line2-edited",
          new_string: "line2",
        },
      },
      {
        name: "todo_write",
        arguments: {
          explanation: "Executing W3 verification checklist across inspector and timeline views.",
          todos: [
            { content: LONG_UNBROKEN_TODO, status: "in_progress" },
            { content: "Verify inspector panel iframe height", status: "completed" },
            { content: "Audit WCAG AA contrast across Studio and TUI", status: "pending" },
            { content: "Validate collapsed diff match counter", status: "pending" },
            { content: "Confirm FIFO toast overflow queue ordering", status: "pending" },
          ],
        },
      },
      {
        name: "bash",
        arguments: {
          command: "echo collapsedNeedleInBashOutput",
        },
      },
    ],
  },
  {
    text: [
      "Updated nested module, tracked tasks, and diagram below:",
      "",
      "```mermaid",
      "flowchart LR",
      "  A[ClientRequestRouterHandlerLongNodeName] --> B[SessionStoreProcessorEngine] --> C[InspectorRendererWidget]",
      "```",
      "",
      "```ts",
      `const wideCodeSampleLine = "${"W".repeat(180)}";`,
      "```",
    ].join("\n"),
  },
  {
    text: "Reading and editing demo.txt with repeated search needle...",
    tool_calls: [
      { name: "read", arguments: { path: "demo.txt" } },
      {
        name: "edit",
        arguments: {
          path: "demo.txt",
          old_string: "before line",
          new_string: "first editUniqueNeedle and second editUniqueNeedle",
        },
      },
    ],
  },
  { text: "Turn 2 conversation message after editing demo.txt." },
  {
    text: "Inspecting and updating src/existing.ts across three edits...",
    tool_calls: [
      { name: "read", arguments: { path: "src/existing.ts" } },
      { name: "edit", arguments: { path: "src/existing.ts", old_string: "a = 1", new_string: "a = 10" } },
      { name: "edit", arguments: { path: "src/existing.ts", old_string: "b = 2", new_string: "b = 20" } },
      { name: "edit", arguments: { path: "src/existing.ts", old_string: "c = 3", new_string: "c = 30" } },
    ],
  },
  { text: "Turn 3 completed updates to existing module." },
];

async function scanWcagContrast(page: Page, contextLabel: string): Promise<void> {
  await page.waitForTimeout(350);
  const failures = await page.evaluate(() => {
    const colorCanvas = document.createElement("canvas");
    colorCanvas.width = 1;
    colorCanvas.height = 1;
    const colorCtx = colorCanvas.getContext("2d", { willReadFrequently: true });
    const parseCssColor = (raw: string): [number, number, number, number] | null => {
      if (!raw || raw === "transparent" || raw === "rgba(0, 0, 0, 0)") return null;
      const mRgb = /rgba?\(\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)(?:\s*[,/]\s*(\d+(?:\.\d+)?))?\s*\)/.exec(raw);
      if (mRgb) {
        return [Number(mRgb[1]), Number(mRgb[2]), Number(mRgb[3]), mRgb[4] !== undefined ? Number(mRgb[4]) : 1];
      }
      const mSrgb = /color\(srgb\s+([\d.-]+)\s+([\d.-]+)\s+([\d.-]+)(?:\s*\/\s*([\d.-]+))?\)/.exec(raw);
      if (mSrgb) {
        const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v * 255)));
        return [clamp(Number(mSrgb[1])), clamp(Number(mSrgb[2])), clamp(Number(mSrgb[3])), mSrgb[4] !== undefined ? Number(mSrgb[4]) : 1];
      }
      const mOklch = /oklch\(\s*([\d.]+%?)\s+([\d.]+)\s+([\d.]+)(?:deg)?(?:\s*\/\s*([\d.]+%?))?\s*\)/.exec(raw);
      if (mOklch) {
        const L = mOklch[1]!.endsWith("%") ? parseFloat(mOklch[1]!) / 100 : parseFloat(mOklch[1]!);
        const C = parseFloat(mOklch[2]!);
        const hDeg = parseFloat(mOklch[3]!);
        const aRaw = mOklch[4];
        const alpha = !aRaw ? 1 : aRaw.endsWith("%") ? parseFloat(aRaw) / 100 : parseFloat(aRaw);
        const h = (hDeg * Math.PI) / 180;
        const a = C * Math.cos(h);
        const b = C * Math.sin(h);
        const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
        const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
        const s_ = L - 0.0894841775 * a - 1.2914855480 * b;
        const l = l_ * l_ * l_;
        const m = m_ * m_ * m_;
        const s = s_ * s_ * s_;
        const to255 = (lin: number) => {
          const cl = Math.max(0, Math.min(1, lin));
          const srgb = cl <= 0.0031308 ? 12.92 * cl : 1.055 * Math.pow(cl, 1 / 2.4) - 0.055;
          return Math.round(srgb * 255);
        };
        return [
          to255(+4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
          to255(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
          to255(-0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s),
          alpha,
        ];
      }
      if (colorCtx) {
        colorCtx.clearRect(0, 0, 1, 1);
        colorCtx.fillStyle = "#000000";
        colorCtx.fillStyle = raw;
        colorCtx.fillRect(0, 0, 1, 1);
        const d = colorCtx.getImageData(0, 0, 1, 1).data;
        const alpha = (d[3] ?? 0) / 255;
        if (alpha <= 0.01) return null;
        return [
          Math.min(255, Math.round((d[0] ?? 0) / alpha)),
          Math.min(255, Math.round((d[1] ?? 0) / alpha)),
          Math.min(255, Math.round((d[2] ?? 0) / alpha)),
          alpha,
        ];
      }
      return null;
    };

    const srgbLin = (c: number) => {
      const n = c / 255;
      return n <= 0.04045 ? n / 12.92 : Math.pow((n + 0.055) / 1.055, 2.4);
    };
    const lum = (rgb: [number, number, number]) =>
      0.2126 * srgbLin(rgb[0]) + 0.7152 * srgbLin(rgb[1]) + 0.0722 * srgbLin(rgb[2]);
    const ratio = (fg: [number, number, number], bg: [number, number, number]) => {
      const l1 = lum(fg);
      const l2 = lum(bg);
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    };
    const compositeOver = (fg: [number, number, number, number], bg: [number, number, number]): [number, number, number] => {
      const a = fg[3];
      return [
        Math.round(fg[0] * a + bg[0] * (1 - a)),
        Math.round(fg[1] * a + bg[1] * (1 - a)),
        Math.round(fg[2] * a + bg[2] * (1 - a)),
      ];
    };

    const isLight = document.documentElement.dataset.mareAppearance === "light";
    const baseBgParsed = parseCssColor(getComputedStyle(document.body).backgroundColor);
    const rootBase: [number, number, number] =
      baseBgParsed && baseBgParsed[3] > 0.9
        ? [baseBgParsed[0], baseBgParsed[1], baseBgParsed[2]]
        : isLight
          ? [255, 255, 255]
          : [11, 11, 13];

    const resolveBg = (el: HTMLElement): [number, number, number] => {
      const layers: Array<[number, number, number, number]> = [];
      let cur: HTMLElement | null = el;
      while (cur) {
        const parsed = parseCssColor(getComputedStyle(cur).backgroundColor);
        if (parsed && parsed[3] > 0.01) {
          layers.push(parsed);
          if (parsed[3] >= 0.99) break;
        }
        cur = cur.parentElement;
      }
      let acc = rootBase;
      for (let i = layers.length - 1; i >= 0; i -= 1) {
        acc = compositeOver(layers[i]!, acc);
      }
      return acc;
    };

    const bad: Array<{ text: string; cls: string; fg: string; bg: string; ratio: number }> = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let node: Node | null;
    while ((node = walker.nextNode())) {
      const txt = node.textContent?.trim() ?? "";
      if (!txt) continue;
      const el = node.parentElement;
      if (!el) continue;
      if (el.closest(".sr-only, [aria-hidden='true'], :disabled, [aria-disabled='true'], svg")) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width < 1 || rect.height < 1) continue;
      const cs = getComputedStyle(el);
      let effectiveOpacity = Number(cs.opacity);
      let anc: HTMLElement | null = el.parentElement;
      while (anc && effectiveOpacity > 0.001) {
        const aOp = Number(getComputedStyle(anc).opacity);
        if (Number.isFinite(aOp)) effectiveOpacity *= aOp;
        anc = anc.parentElement;
      }
      if (cs.display === "none" || cs.visibility === "hidden" || effectiveOpacity <= 0.001) continue;
      const fgParsed = parseCssColor(cs.color);
      if (!fgParsed) continue;
      const bg = resolveBg(el);
      const effectiveFg: [number, number, number, number] = [
        fgParsed[0],
        fgParsed[1],
        fgParsed[2],
        fgParsed[3] * effectiveOpacity,
      ];
      const fg =
        effectiveFg[3] < 0.99
          ? compositeOver(effectiveFg, bg)
          : ([effectiveFg[0], effectiveFg[1], effectiveFg[2]] as [number, number, number]);
      const r = ratio(fg, bg);
      if (r < 4.5) {
        bad.push({
          text: txt.slice(0, 48),
          cls: `${el.tagName.toLowerCase()}.${String(el.className).replace(/\s+/g, ".")}`,
          fg: `rgb(${fg.join(",")})`,
          bg: `rgb(${bg.join(",")})`,
          ratio: Number(r.toFixed(2)),
        });
      }
    }
    return bad;
  });

  expect(failures, `WCAG 2.1 AA contrast failures in ${contextLabel}`).toEqual([]);
}

function createTodoFixturePluginDir(): { pluginDir: string; cleanup: () => void } {
  const root = mkdtempSync(join(tmpdir(), "mare-todo-fixture-"));
  const distDir = join(root, "dist");
  mkdirSync(distDir, { recursive: true });
  const sdkEntry = resolve(REPO_ROOT, "packages", "panel-sdk", "src", "index.ts");
  const entryTs = join(root, "panel-main.ts");
  const outJs = join(root, "panel-main.bundle.js");
  writeFileSync(
    entryTs,
    `import { mountMarePanel, type SanitizedThemeSnapshot } from ${JSON.stringify(sdkEntry)};
function applyTheme(root: HTMLElement, theme: SanitizedThemeSnapshot | null) {
  if (!theme) return;
  const bg = theme.styles.MarePanel?.bg ?? theme.styles.Normal?.bg;
  const fg = theme.styles.MareText?.fg ?? theme.styles.Normal?.fg;
  const border = theme.styles.MareBorder?.fg;
  const accent = theme.styles.MareAccent?.fg;
  if (bg) root.style.setProperty("--panel-bg", bg);
  if (fg) root.style.setProperty("--panel-fg", fg);
  if (border) root.style.setProperty("--panel-border", border);
  if (accent) root.style.setProperty("--panel-accent", accent);
}
const rootEl = document.getElementById("panel-root") ?? document.body;
void mountMarePanel((ctx) => {
  applyTheme(rootEl, ctx.theme);
  const stopTheme = ctx.onThemeChange((t) => applyTheme(rootEl, t));
  rootEl.innerHTML = [1, 2, 3, 4, 5]
    .map((n) => \`<div class="card">\${n}. Todo fixture checklist item \${n}</div>\`)
    .join("");
  return () => {
    stopTheme();
    rootEl.replaceChildren();
  };
});
`,
    "utf8",
  );
  const buildProc = spawnSync(
    "bun",
    ["build", entryTs, "--target", "browser", "--format", "iife", "--outfile", outJs],
    { cwd: REPO_ROOT, encoding: "utf8" },
  );
  if (buildProc.status !== 0 || !existsSync(outJs)) {
    rmSync(root, { recursive: true, force: true });
    throw new Error(`Failed to bundle todo fixture panel HTML: ${buildProc.stderr}`);
  }
  const bundledJs = readFileSync(outJs, "utf8").replace(/<\/script/gi, "<\\/script");
  rmSync(entryTs, { force: true });
  rmSync(outJs, { force: true });
  writeFileSync(
    join(distDir, "index.html"),
    `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>Todos</title>
<style>
  :root { --panel-bg: #141824; --panel-fg: #e2e8f0; --panel-border: #2a3347; --panel-accent: #7aa2f7; }
  html, body { margin: 0; padding: 0; background: var(--panel-bg); color: var(--panel-fg); font: 13px/1.4 ui-sans-serif, system-ui, sans-serif; }
  #panel-root { padding: 10px; display: flex; flex-direction: column; gap: 8px; }
  .card { border: 1px solid var(--panel-border); border-radius: 8px; padding: 10px 12px; }
</style>
</head>
<body>
  <div id="panel-root">Loading todos…</div>
  <script>${bundledJs}</script>
</body>
</html>
`,
    "utf8",
  );
  buildWebBuildManifest({
    distDir,
    manifestPath: join(root, "web-build.json"),
    plugin: "todo",
  });
  writeFileSync(
    join(root, "mare-plugin.toml"),
    `name = "todo"\nversion = "0.1.0"\ndescription = "CI fixture todo inspector panel"\ncategory = "tools"\nrequires = ">=1.0.0"\nlicense = "MIT"\n`,
    "utf8",
  );
  writeFileSync(
    join(root, "init.lua"),
    `return {
  name = "todo",
  web = {
    dir = "dist",
    prefix = "/panels/todo",
    index = "index.html",
    build_manifest = "web-build.json",
    panels = {
      {
        panel_id = "checklist",
        title = "Todos",
        slot = "inspector",
        scope = "session",
        entry = "index.html",
        order = 10,
      },
    },
  },
}
`,
    "utf8",
  );
  return {
    pluginDir: root,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

test.describe("workbench, search, and inspector verification", () => {
  test("verifies live mare workbench flows across desktop/tablet/mobile & contrast", async ({ browser }) => {
    const envPluginsDir = process.env.MARE_OFFICIAL_PLUGINS_DIR;
    const envTodoDir = envPluginsDir ? join(envPluginsDir, "todo") : "";
    const useEnvTodo = Boolean(envTodoDir && existsSync(join(envTodoDir, "mare-plugin.toml")));
    const tempTodo = useEnvTodo ? null : createTodoFixturePluginDir();
    const todoPluginDir = useEnvTodo ? envTodoDir : tempTodo!.pluginDir;
    const hasTodoPlugin = existsSync(join(todoPluginDir, "mare-plugin.toml"));
    expect(hasTodoPlugin).toBe(true);

    let harness: Awaited<ReturnType<typeof startMareWebHarness>> | null = null;
    try {
      harness = await startMareWebHarness({
        fauxScript,
        preset: "full-access",
        extraPlugins: { "w3-e2e": w3PluginScript },
        extraPluginDirs: { todo: todoPluginDir },
      });
      mkdirSync(join(harness.wsDir, "src/deeply/nested/workspace"), { recursive: true });
      writeFileSync(join(harness.wsDir, "attach-note.txt"), "Attachment payload for target sizing\n", "utf8");
      writeFileSync(join(harness.wsDir, "demo.txt"), "before line\n", "utf8");
      writeFileSync(
        join(harness.wsDir, "src/existing.ts"),
        "export const a = 1;\nexport const b = 2;\nexport const c = 3;\n",
        "utf8",
      );

      const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const page = await context.newPage();
      const browserErrors = attachBrowserErrorCollector(page);

      try {
        await page.goto(`${harness.baseUrl}/ui/?token=${encodeURIComponent(harness.token)}`, {
          waitUntil: "domcontentloaded",
        });
        await waitForConnected(page, { requireLiveSync: true });

        const inputProbe = await page.evaluate(() => {
          const fileInp = document.querySelector('input[type="file"].sr-only') as HTMLInputElement | null;
          const skipLinks = Array.from(document.querySelectorAll("a.skip-link")).map((a) => ({
            href: a.getAttribute("href"),
            text: a.textContent?.trim(),
          }));
          return { fileTabIdx: fileInp?.getAttribute("tabindex"), skipLinks };
        });
        expect(inputProbe.fileTabIdx).toBe("-1");
        expect(inputProbe.skipLinks.some((s) => s.href === "#composer-input")).toBe(true);

        const textarea = page.locator("textarea#composer-input");
        const beforeFocusRing = await page.evaluate(() => {
          const ta = document.querySelector("textarea#composer-input") as HTMLTextAreaElement;
          const box = document.querySelector(".composer-box") as HTMLElement;
          ta.blur();
          const cs = getComputedStyle(box);
          return { borderColor: cs.borderColor, boxShadow: cs.boxShadow };
        });
        await page.keyboard.press("Tab");
        await page.keyboard.press("Tab");
        const focusedBySkip = await page.evaluate(() => document.activeElement?.getAttribute("href"));
        if (focusedBySkip === "#composer-input") {
          await page.keyboard.press("Enter");
        } else {
          for (let i = 0; i < 30; i += 1) {
            const isTa = await page.evaluate(() => document.activeElement?.id === "composer-input");
            if (isTa) break;
            await page.keyboard.press("Tab");
          }
        }
        await page.waitForTimeout(180);
        const afterFocusRing = await page.evaluate(() => {
          const box = document.querySelector(".composer-box") as HTMLElement;
          const cs = getComputedStyle(box);
          return {
            activeId: document.activeElement?.id ?? "",
            borderColor: cs.borderColor,
            boxShadow: cs.boxShadow,
          };
        });
        expect(afterFocusRing.activeId).toBe("composer-input");
        expect(afterFocusRing.borderColor).not.toBe(beforeFocusRing.borderColor);
        expect(afterFocusRing.boxShadow).not.toBe("none");
        expect(afterFocusRing.boxShadow.length).toBeGreaterThan(4);
        expect(afterFocusRing.boxShadow).not.toBe(beforeFocusRing.boxShadow);

        await page.setInputFiles('input[type="file"].sr-only', join(harness.wsDir, "attach-note.txt"));
        const rmBtn = page.locator(".composer-attachment-remove").first();
        await rmBtn.waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
        const rmDesktopRect = await rmBtn.boundingBox();
        expect(rmDesktopRect).not.toBeNull();
        expect(rmDesktopRect!.width).toBeGreaterThanOrEqual(24);
        expect(rmDesktopRect!.height).toBeGreaterThanOrEqual(24);
        await rmBtn.click();
        await rmBtn.waitFor({ state: "hidden", timeout: scaleTimeout(3_000) });

        await textarea.fill("/tree");
        await page.locator("#composer-slash-listbox .slash-item").first().waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
        const slashFirst = await page.locator("#composer-slash-listbox .slash-item").first().innerText();
        expect(slashFirst).toContain("/tree");
        await textarea.fill("/hotkey");
        await page.waitForTimeout(100);
        expect(await page.locator("#composer-slash-listbox .slash-item").count()).toBe(0);
        await textarea.fill("");

        await page.keyboard.press("Control+k");
        const palInput = page.locator('[data-component="command-palette"] input');
        await palInput.waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
        await palInput.fill("tree");
        await page.waitForTimeout(80);
        const firstPalTitle = await page.locator(".cmd-palette-item .cmd-palette-title").first().innerText();
        expect(firstPalTitle).toBe("/tree");
        await palInput.fill("/hotkeys");
        await page.waitForTimeout(80);
        expect(await page.locator('[data-component="command-palette"] .cmd-palette-item').count()).toBe(0);
        await page.keyboard.press("Escape");

        await page.locator('button[title="Switch permission preset"]').click();
        await page.locator(".dialog-content button", { hasText: "full-access" }).click();
        await page.locator('[role="dialog"]').waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
        expect(await page.evaluate(() => document.querySelectorAll('[role="dialog"]').length)).toBe(1);
        await page.locator('[role="dialog"] button', { hasText: "Yes" }).click();
        await page.locator('[role="dialog"]').waitFor({ state: "hidden", timeout: scaleTimeout(5_000) });

        await textarea.fill("Run W3 multi-tool verification");
        await page.locator('button[aria-label="Send"]:not([disabled])').waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
        await page.locator('button[aria-label="Send"]').click();
        await page.waitForFunction(
          () =>
            document.body.innerText.includes("Updated nested module, tracked tasks, and diagram below") &&
            document.querySelector('[data-component="mare-app"]')?.getAttribute("data-busy") === "false",
          null,
          { timeout: scaleTimeout(20_000) },
        );

        const toolTitles = await page.evaluate(() =>
          Array.from(document.querySelectorAll(".collapsible-title")).map((el) => el.textContent ?? ""),
        );
        expect(toolTitles.some((t) => t.includes(`Write(${LONG_NESTED_PATH})`) || t.includes("Write(src/)"))).toBe(true);
        expect(toolTitles.some((t) => t.includes(harness!.wsDir))).toBe(false);

        await page.waitForFunction(
          () => {
            const pres = Array.from(document.querySelectorAll('[data-component="code-block"] pre'));
            return pres.some((p) => p.scrollWidth > p.clientWidth && p.getAttribute("tabindex") === "0");
          },
          null,
          { timeout: scaleTimeout(5_000) },
        );

        const todoOverflow = await page.evaluate(() => {
          const tl = document.querySelector(".timeline-scroll") as HTMLElement | null;
          return tl ? tl.scrollWidth > tl.clientWidth + 2 : false;
        });
        expect(todoOverflow).toBe(false);

        const inspToggle = page.locator('button[aria-label="Toggle workbench inspector"]');
        await inspToggle.click();
        const inspPane = page.locator("#workbench-inspector");
        await inspPane.waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
        const inspChangesText = await inspPane.innerText();
        expect(inspChangesText).toContain("+3");
        expect(inspChangesText).not.toContain("+5");

        const firstInspectorChangeTrigger = inspPane.locator(".inspector-row button.collapsible-trigger").first();
        if ((await firstInspectorChangeTrigger.getAttribute("aria-expanded")) !== "true") {
          await firstInspectorChangeTrigger.click();
          await page.waitForTimeout(80);
        }
        const diffTruncCheck = await page.evaluate(() => {
          const pane = document.querySelector("#workbench-inspector") as HTMLElement;
          const hdr = pane.querySelector(".diff-header") as HTMLElement | null;
          const fileEl = hdr?.querySelector(".diff-header-file") as HTMLElement | null;
          const closeBtn = pane.querySelector(".inspector-close-btn") as HTMLButtonElement | null;
          return {
            paneOverflow: pane.scrollWidth > pane.clientWidth + 2,
            hdrOverflow: hdr ? hdr.scrollWidth > hdr.clientWidth : false,
            hasFileEl: Boolean(fileEl),
            fileTruncated: fileEl ? fileEl.scrollWidth > fileEl.clientWidth + 1 : false,
            closeVisible: closeBtn ? getComputedStyle(closeBtn).display !== "none" : false,
          };
        });
        expect(diffTruncCheck.closeVisible).toBe(true);
        expect(diffTruncCheck.paneOverflow).toBe(false);
        expect(diffTruncCheck.hdrOverflow).toBe(false);
        expect(diffTruncCheck.hasFileEl).toBe(true);
        expect(diffTruncCheck.fileTruncated).toBe(false);

        await page.locator("#workbench-inspector .inspector-close-btn").focus();
        await page.keyboard.press("Escape");
        await page.waitForFunction(() => document.querySelector("#workbench-inspector")?.classList.contains("collapsed"), null, { timeout: scaleTimeout(3_000) });
        await inspToggle.click();

        if (hasTodoPlugin) {
          await page.locator('#workbench-inspector [role="tab"]', { hasText: "Runtime" }).click();
          const todoLauncher = page.locator('[data-panel-launcher="todo:checklist"]');
          await todoLauncher.waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
          await todoLauncher.click();
          const todoIframe = page.locator(".inspector-panel-slot iframe");
          await todoIframe.waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
          const todoFrame = page.frameLocator(".inspector-panel-slot iframe");
          await todoFrame.locator(".card", { hasText: "5." }).waitFor({ state: "visible", timeout: scaleTimeout(8_000) });
          await page.waitForTimeout(150);
          const hostMetrics = await page.evaluate(() => {
            const slot = document.querySelector(".inspector-panel-slot") as HTMLElement | null;
            const iframe = document.querySelector(".inspector-panel-slot iframe") as HTMLIFrameElement | null;
            return {
              slotH: slot ? Math.round(slot.getBoundingClientRect().height) : 0,
              iframeH: iframe ? Math.round(iframe.getBoundingClientRect().height) : 0,
            };
          });
          const frameMetrics = await todoFrame.locator("body").evaluate(() => {
            const vh = window.innerHeight;
            const itemCards = Array.from(document.querySelectorAll(".card")).filter((el) =>
              /^[1-5]\./.test((el.textContent ?? "").trim()),
            );
            const visibleCards = itemCards.filter((el) => {
              const r = el.getBoundingClientRect();
              return r.height > 0 && r.top >= 0 && r.bottom <= vh;
            });
            return { totalCards: itemCards.length, visibleCards: visibleCards.length };
          });
          expect(hostMetrics.slotH).toBeGreaterThanOrEqual(420);
          expect(hostMetrics.iframeH).toBeGreaterThanOrEqual(380);
          expect(frameMetrics.totalCards).toBe(5);
          expect(frameMetrics.visibleCards).toBeGreaterThanOrEqual(3);
          await page.locator('button[aria-label="Close inspector panel"]').click();
          await page.locator('#workbench-inspector [role="tab"]', { hasText: "Changes" }).click();
        }

        await page.locator("#workbench-inspector .inspector-close-btn").click();
        await page.waitForFunction(() => document.querySelector("#workbench-inspector")?.classList.contains("collapsed"), null, { timeout: scaleTimeout(3_000) });

        await textarea.fill("Edit demo.txt");
        await page.locator('button[aria-label="Send"]:not([disabled])').click();
        await page.waitForFunction(
          () =>
            document.body.innerText.includes("Turn 2 conversation message after editing demo.txt.") &&
            document.querySelector('[data-component="mare-app"]')?.getAttribute("data-busy") === "false",
          null,
          { timeout: scaleTimeout(15_000) },
        );

        await textarea.focus();
        await page.keyboard.press("Control+f");
        const searchInput = page.locator('input[aria-label="Search transcript"]');
        await searchInput.waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
        await searchInput.fill("reasoningMatchToken");
        await page.waitForFunction(() => document.querySelectorAll("mark.search-highlight").length > 0, null, { timeout: scaleTimeout(5_000) });
        const autoExpandedCount = await page.evaluate(
          () => Array.from(document.querySelectorAll('.collapsible-trigger[aria-expanded="true"]')).length,
        );
        expect(autoExpandedCount).toBeGreaterThanOrEqual(1);

        await searchInput.fill("editUniqueNeedle");
        await page.waitForFunction(
          () =>
            document.querySelector('[data-component="search-match-count"]')?.textContent?.trim() === "1 of 2" &&
            document.querySelectorAll("mark.search-highlight").length === 2,
          null,
          { timeout: scaleTimeout(5_000) },
        );
        const firstMarkActive = await page.evaluate(() => {
          const marks = Array.from(document.querySelectorAll("mark.search-highlight"));
          return marks.length === 2 && marks[0]!.classList.contains("search-highlight-current");
        });
        expect(firstMarkActive).toBe(true);
        await page.locator('button[aria-label="Next match"]').click();
        await page.waitForFunction(
          () => document.querySelector('[data-component="search-match-count"]')?.textContent?.trim() === "2 of 2",
          null,
          { timeout: scaleTimeout(3_000) },
        );
        const secondMarkActive = await page.evaluate(() => {
          const marks = Array.from(document.querySelectorAll("mark.search-highlight"));
          return marks.length === 2 && marks[1]!.classList.contains("search-highlight-current");
        });
        expect(secondMarkActive).toBe(true);
        await page.keyboard.press("Escape");

        await textarea.fill("Update src/existing.ts");
        await page.locator('button[aria-label="Send"]:not([disabled])').click();
        await page.waitForFunction(
          () =>
            document.body.innerText.includes("Turn 3 completed updates to existing module.") &&
            document.querySelector('[data-component="mare-app"]')?.getAttribute("data-busy") === "false",
          null,
          { timeout: scaleTimeout(15_000) },
        );

        await textarea.focus();
        await page.keyboard.press("Control+f");
        await searchInput.waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
        await searchInput.fill("src/existing.ts");
        await page.waitForFunction(
          () => {
            const txt = document.querySelector('[data-component="search-match-count"]')?.textContent?.trim() ?? "";
            const m = /^1 of (\d+)$/.exec(txt);
            if (!m) return false;
            const primaryMarks = document.querySelectorAll("mark.search-highlight:not(.search-highlight-cont)").length;
            return Number(m[1]) >= 8 && primaryMarks === Number(m[1]);
          },
          null,
          { timeout: scaleTimeout(5_000) },
        );
        const splitPathAudit = await page.evaluate(() => {
          const txt = document.querySelector('[data-component="search-match-count"]')?.textContent?.trim() ?? "";
          const total = Number(/^1 of (\d+)$/.exec(txt)?.[1] ?? "0");
          const primaryMarks = document.querySelectorAll("mark.search-highlight:not(.search-highlight-cont)").length;
          const splitStarts = document.querySelectorAll('.change-path-dir mark[data-split-hl="start"]').length;
          const splitConts = document.querySelectorAll('.change-path-file mark.search-highlight-cont[data-split-hl="cont"]').length;
          return { total, primaryMarks, splitStarts, splitConts };
        });
        expect(splitPathAudit.total).toBeGreaterThanOrEqual(8);
        expect(splitPathAudit.primaryMarks).toBe(splitPathAudit.total);
        expect(splitPathAudit.splitStarts).toBe(4);
        expect(splitPathAudit.splitConts).toBe(4);
        for (let step = 2; step <= splitPathAudit.total; step += 1) {
          await page.locator('button[aria-label="Next match"]').click();
          await page.waitForFunction(
            (expected) => document.querySelector('[data-component="search-match-count"]')?.textContent?.trim() === expected,
            `${step} of ${splitPathAudit.total}`,
            { timeout: scaleTimeout(3_000) },
          );
          const curCheck = await page.evaluate((idx) => {
            const primaries = Array.from(document.querySelectorAll("mark.search-highlight:not(.search-highlight-cont)"));
            const active = primaries.filter((m) => m.classList.contains("search-highlight-current"));
            const target = primaries[idx] as HTMLElement | undefined;
            let contActive = true;
            if (target?.dataset.splitHl === "start") {
              const fileEl = target.closest("[data-split-dir]")?.nextElementSibling;
              const cont = fileEl?.querySelector('mark.search-highlight-cont[data-split-hl="cont"]');
              contActive = Boolean(cont?.classList.contains("search-highlight-current"));
            }
            return active.length === 1 && active[0] === target && contActive;
          }, step - 1);
          expect(curCheck).toBe(true);
        }
        await page.keyboard.press("Escape");

        const assertToastNoOverlap = async (label: string, expectInspectorOpen = true, expectComposer = true) => {
          let prevVal = "";
          if (expectComposer) {
            prevVal = await textarea.inputValue();
            await textarea.fill("trial-check");
            await page.locator('button[aria-label="Send"]:not([disabled])').waitFor({ state: "visible", timeout: scaleTimeout(3_000) });
          }
          const overlap = await page.evaluate(({ checkInsp, checkComp }) => {
            const rectsOverlap = (a: DOMRect, b: DOMRect) =>
              a.width > 0 && a.height > 0 && b.width > 0 && b.height > 0 &&
              a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
            const toastEls = [
              document.querySelector(".toast-stack"),
              ...Array.from(document.querySelectorAll(".toast-item")),
            ].filter((el): el is HTMLElement => Boolean(el));
            const targets: HTMLElement[] = [
              document.querySelector(".topbar"),
              document.querySelector(".timeline-search-bar"),
              document.querySelector('button[aria-label="Next match"]'),
              document.querySelector('button[aria-label="Close transcript search"]'),
            ].filter((el): el is HTMLElement => Boolean(el));
            if (checkComp) {
              for (const el of [document.querySelector(".composer-box"), document.querySelector('button[aria-label="Send"]')]) {
                if (el) targets.push(el as HTMLElement);
              }
            }
            if (checkInsp) {
              const insp = document.querySelector("#workbench-inspector") as HTMLElement | null;
              if (insp && !insp.classList.contains("collapsed")) {
                targets.push(insp);
                for (const el of insp.querySelectorAll(".inspector-header, .inspector-row, button")) {
                  targets.push(el as HTMLElement);
                }
              }
            }
            const hits: Array<{ toast: string; target: string }> = [];
            for (const tEl of toastEls) {
              const tr = tEl.getBoundingClientRect();
              if (tr.width <= 0 || tr.height <= 0) continue;
              for (const gEl of targets) {
                const gr = gEl.getBoundingClientRect();
                if (rectsOverlap(tr, gr)) {
                  hits.push({ toast: tEl.className, target: gEl.id || gEl.getAttribute("aria-label") || gEl.className || gEl.tagName });
                }
              }
            }
            return { toastCount: document.querySelectorAll(".toast-item").length, hits };
          }, { checkInsp: expectInspectorOpen, checkComp: expectComposer });
          expect(overlap.toastCount, `${label}`).toBeGreaterThanOrEqual(1);
          expect(overlap.hits, `toast overlap in ${label}`).toEqual([]);
          if (expectComposer) {
            await page.locator('button[aria-label="Send"]:not([disabled])').click({ trial: true });
            await textarea.fill(prevVal);
          }
          if (expectInspectorOpen) {
            await page.locator("#workbench-inspector .inspector-close-btn").click({ trial: true });
          }
          if (await page.locator(".timeline-search-bar").isVisible()) {
            await page.locator('button[aria-label="Close transcript search"]').click({ trial: true });
            const nextBtn = page.locator('button[aria-label="Next match"]');
            if (await nextBtn.isEnabled()) {
              await nextBtn.click({ trial: true });
            }
          }
        };

        const clearAllToasts = async () => {
          while ((await page.locator(".toast-item .toast-dismiss").count()) > 0) {
            await page.locator(".toast-item .toast-dismiss").first().click();
            await page.waitForTimeout(30);
          }
        };
        await clearAllToasts();

        await textarea.fill("/w3-burst6");
        await page.locator('button[aria-label="Send"]:not([disabled])').click();
        await page.waitForFunction(() => document.querySelectorAll(".toast-item").length === 5, null, { timeout: scaleTimeout(5_000) });
        await inspToggle.click();
        await page.waitForFunction(() => !document.querySelector("#workbench-inspector")?.classList.contains("collapsed"), null, { timeout: scaleTimeout(3_000) });
        await page.locator('#workbench-inspector [role="tab"]', { hasText: "Changes" }).click();
        await page.locator("#workbench-inspector button", { hasText: "Expand all" }).waitFor({ state: "visible", timeout: scaleTimeout(3_000) });
        for (const vp of [
          { label: "Part A 1440x900", width: 1440, height: 900 },
          { label: "Part A 1024x800", width: 1024, height: 800 },
          { label: "Part A 820x800", width: 820, height: 800 },
          { label: "Part A 768x800", width: 768, height: 800 },
        ]) {
          await page.setViewportSize({ width: vp.width, height: vp.height });
          await page.waitForTimeout(100);
          if (await page.evaluate(() => document.querySelector("#workbench-inspector")?.classList.contains("collapsed"))) {
            await inspToggle.click();
            await page.waitForFunction(() => !document.querySelector("#workbench-inspector")?.classList.contains("collapsed"), null, { timeout: scaleTimeout(3_000) });
          }
          await assertToastNoOverlap(`${vp.label} with inspector Changes open`, true);
        }

        const toolPath768 = await page.evaluate(() => {
          const titles = Array.from(document.querySelectorAll(".collapsible-title.change-path"));
          const writeTitle = titles.find((el) => el.textContent?.includes("Write(")) as HTMLElement | undefined;
          if (!writeTitle) return null;
          const prefix = writeTitle.querySelector(".change-path-prefix") as HTMLElement | null;
          const file = writeTitle.querySelector(".change-path-file") as HTMLElement | null;
          const titleRect = writeTitle.getBoundingClientRect();
          const prefixRect = prefix?.getBoundingClientRect();
          const fileRect = file?.getBoundingClientRect();
          const fileCs = file ? getComputedStyle(file) : null;
          return {
            prefixText: prefix?.textContent ?? "",
            prefixWidth: prefixRect?.width ?? 0,
            fileOverflowCss: fileCs ? `${fileCs.overflowX}/${fileCs.textOverflow}` : "",
            fileFitsTitle: fileRect ? fileRect.right <= titleRect.right + 1 : false,
          };
        });
        expect(toolPath768).not.toBeNull();
        expect(toolPath768!.prefixText).toBe("Write(");
        expect(toolPath768!.prefixWidth).toBeGreaterThan(20);
        expect(toolPath768!.fileOverflowCss).toBe("hidden/ellipsis");
        expect(toolPath768!.fileFitsTitle).toBe(true);

        await page.setViewportSize({ width: 390, height: 844 });
        await page.waitForTimeout(100);
        const toolPath390 = await page.evaluate(() => {
          const titles = Array.from(document.querySelectorAll(".collapsible-title.change-path"));
          const writeTitle = titles.find((el) => el.textContent?.includes("Write(")) as HTMLElement | undefined;
          if (!writeTitle) return null;
          const prefix = writeTitle.querySelector(".change-path-prefix") as HTMLElement | null;
          const file = writeTitle.querySelector(".change-path-file") as HTMLElement | null;
          const titleRect = writeTitle.getBoundingClientRect();
          const prefixRect = prefix?.getBoundingClientRect();
          const fileRect = file?.getBoundingClientRect();
          const fileCs = file ? getComputedStyle(file) : null;
          return {
            prefixText: prefix?.textContent ?? "",
            prefixWidth: prefixRect?.width ?? 0,
            fileOverflowCss: fileCs ? `${fileCs.overflowX}/${fileCs.textOverflow}` : "",
            fileFitsTitle: fileRect ? fileRect.right <= titleRect.right + 1 : false,
          };
        });
        expect(toolPath390).not.toBeNull();
        expect(toolPath390!.prefixText).toBe("Write(");
        expect(toolPath390!.prefixWidth).toBeGreaterThan(20);
        expect(toolPath390!.fileOverflowCss).toBe("hidden/ellipsis");
        expect(toolPath390!.fileFitsTitle).toBe(true);
        const mermaid390 = await page.evaluate(() => {
          const cards = Array.from(document.querySelectorAll(".mermaid-card"));
          return {
            docOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth + 2,
            mermaidCount: cards.length,
            mermaidOverflow: cards.some(
              (c) => c.getBoundingClientRect().width > 390 || c.scrollWidth > c.clientWidth,
            ),
          };
        });
        expect(mermaid390.docOverflow).toBe(false);
        expect(mermaid390.mermaidCount).toBeGreaterThanOrEqual(1);
        expect(mermaid390.mermaidOverflow).toBe(false);

        await page.setViewportSize({ width: 1440, height: 900 });
        await page.waitForTimeout(100);
        if (!(await page.evaluate(() => document.querySelector("#workbench-inspector")?.classList.contains("collapsed")))) {
          await page.locator("#workbench-inspector .inspector-close-btn").click();
          await page.waitForFunction(() => document.querySelector("#workbench-inspector")?.classList.contains("collapsed"), null, { timeout: scaleTimeout(3_000) });
        }
        if (await page.evaluate(() => document.querySelector("#sessions-sidebar")?.classList.contains("collapsed"))) {
          await page.getByRole("button", { name: "Toggle sessions sidebar" }).click();
          await page.waitForFunction(() => !document.querySelector("#sessions-sidebar")?.classList.contains("collapsed"), null, { timeout: scaleTimeout(3_000) });
        }
        const burst6Texts = await page.evaluate(() =>
          Array.from(document.querySelectorAll(".toast-item .toast-text")).map((el) => el.textContent?.trim()),
        );
        expect(burst6Texts).toEqual(["burst toast 1", "burst toast 2", "burst toast 3", "burst toast 4", "burst toast 5"]);
        await page.locator(".toast-item .toast-dismiss").first().click();
        await page.waitForTimeout(60);
        const burst6After = await page.evaluate(() =>
          Array.from(document.querySelectorAll(".toast-item .toast-text")).map((el) => el.textContent?.trim()),
        );
        expect(burst6After).toEqual(["burst toast 2", "burst toast 3", "burst toast 4", "burst toast 5", "burst toast 6"]);
        await clearAllToasts();

        await textarea.fill("/w3-burst8");
        await page.locator('button[aria-label="Send"]:not([disabled])').click();
        await page.waitForFunction(() => document.querySelectorAll(".toast-item").length === 5, null, { timeout: scaleTimeout(5_000) });
        const revealed8: string[] = [];
        for (let i = 0; i < 3; i++) {
          await page.locator(".toast-item .toast-dismiss").first().click();
          await page.waitForTimeout(50);
          const lastTxt = await page.evaluate(() => {
            const items = document.querySelectorAll(".toast-item .toast-text");
            return items[items.length - 1]?.textContent?.trim() ?? "";
          });
          revealed8.push(lastTxt);
        }
        expect(revealed8).toEqual(["fifo8 toast 6", "fifo8 toast 7", "fifo8 toast 8"]);
        await clearAllToasts();

        await textarea.fill("/w3-burst6");
        await page.locator('button[aria-label="Send"]:not([disabled])').click();
        await page.waitForFunction(() => document.querySelectorAll(".toast-item").length === 5, null, { timeout: scaleTimeout(5_000) });
        if (await page.evaluate(() => document.querySelector("#workbench-inspector")?.classList.contains("collapsed"))) {
          await inspToggle.click();
          await page.waitForFunction(() => !document.querySelector("#workbench-inspector")?.classList.contains("collapsed"), null, { timeout: scaleTimeout(3_000) });
        }
        await textarea.focus();
        await page.keyboard.press("Control+f");
        await searchInput.waitFor({ state: "visible", timeout: scaleTimeout(3_000) });
        await searchInput.fill("src/existing.ts");
        await page.locator('button[aria-label="Next match"]:not([disabled])').waitFor({ state: "visible", timeout: scaleTimeout(3_000) });
        await assertToastNoOverlap("Part A 1440x900 with Ctrl+F search + inspector", true, true);
        await searchInput.press("Escape");
        await page.locator(".timeline-search-bar").waitFor({ state: "hidden", timeout: scaleTimeout(3_000) });

        await page.locator("#sessions-sidebar button", { hasText: "Settings" }).click();
        await page.locator('[data-component="settings-view"]').waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
        await assertToastNoOverlap("Part A 1440x900 #/settings with inspector", true, false);
        await page.locator('button[aria-label="Back to thread"]').click();
        await page.locator("#main-timeline").waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
        await page.locator("#workbench-inspector .inspector-close-btn").click();
        await page.waitForFunction(() => document.querySelector("#workbench-inspector")?.classList.contains("collapsed"), null, { timeout: scaleTimeout(3_000) });
        await clearAllToasts();

        await textarea.fill("/theme nonexistent_xyz");
        await page.locator('button[aria-label="Send"]:not([disabled])').click();
        await page.waitForFunction(() => document.querySelectorAll(".toast-item.error").length >= 1, null, { timeout: scaleTimeout(5_000) });
        await page.waitForTimeout(150);
        const themeErrToasts = await page.evaluate(() =>
          Array.from(document.querySelectorAll(".toast-item")).map((el) => ({
            cls: el.className,
            text: el.querySelector(".toast-text")?.textContent?.trim() ?? el.textContent?.trim(),
          })),
        );
        const matchingThemeToasts = themeErrToasts.filter((t) => t.text?.includes("nonexistent_xyz"));
        expect(matchingThemeToasts.length).toBe(1);
        expect(matchingThemeToasts[0]!.cls).toContain("error");
        await clearAllToasts();

        const toggleAppBtn = page.locator('button[title="Toggle appearance"]');
        await toggleAppBtn.waitFor({ state: "visible", timeout: scaleTimeout(5_000) });

        const auditAllViewsInTheme = async (themeLabel: string) => {
          if (hasTodoPlugin) {
            await inspToggle.click();
            await page.locator('#workbench-inspector [role="tab"]', { hasText: "Runtime" }).click();
            await page.waitForTimeout(100);
          }
          await scanWcagContrast(page, `${themeLabel} / Workbench`);
          if (hasTodoPlugin) {
            await page.locator("#workbench-inspector .inspector-close-btn").click();
            await page.waitForFunction(
              () => document.querySelector("#workbench-inspector")?.classList.contains("collapsed"),
              null,
              { timeout: scaleTimeout(3_000) },
            );
          }

          await page.keyboard.press("Control+k");
          await page.locator('[data-component="command-palette"]').waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
          await scanWcagContrast(page, `${themeLabel} / Command Palette`);
          await page.keyboard.press("Escape");
          await page.locator('[data-component="command-palette"]').waitFor({ state: "hidden", timeout: scaleTimeout(5_000) });

          await page.locator('button[title="Select model and reasoning effort"]').click();
          await page.locator('[role="dialog"]').waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
          await scanWcagContrast(page, `${themeLabel} / Model Picker`);
          await page.keyboard.press("Escape");
          await page.locator('[role="dialog"]').waitFor({ state: "hidden", timeout: scaleTimeout(5_000) });

          await page.locator("#sessions-sidebar button", { hasText: "Plugins" }).click();
          await page.locator('[data-component="plugins-view"]').waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
          await page.locator('[data-component="plugins-view"] button[aria-label="Refresh Plugins"]:not([disabled])').waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
          await scanWcagContrast(page, `${themeLabel} / Plugins`);

          await page.locator("#sessions-sidebar button", { hasText: "Settings" }).click();
          await page.locator('[data-component="settings-view"]').waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
          await page.locator('[data-component="settings-view"] button[aria-label="Refresh Settings"]:not([disabled])').waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
          await scanWcagContrast(page, `${themeLabel} / Settings`);

          await page.locator('button[aria-label="Back to thread"]').click();
          await page.locator("#main-timeline").waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
        };

        const switchShellThemeViaPalette = async (target: "TUI" | "Studio") => {
          await page.keyboard.press("Control+k");
          const pal = page.locator('[data-component="command-palette"] input');
          await pal.waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
          await pal.fill(`Switch web shell to ${target} theme`);
          await page.waitForTimeout(80);
          await pal.press("Enter");
          await page.waitForFunction(
            (expected) => document.documentElement.dataset.mareShellTheme === expected,
            target.toLowerCase(),
            { timeout: scaleTimeout(3_000) },
          );
        };

        if ((await page.evaluate(() => document.documentElement.dataset.mareAppearance)) !== "dark") {
          await toggleAppBtn.click();
          await page.waitForFunction(() => document.documentElement.dataset.mareAppearance === "dark", null, { timeout: scaleTimeout(3_000) });
        }
        await auditAllViewsInTheme("Studio Dark");

        await toggleAppBtn.click();
        await page.waitForFunction(() => document.documentElement.dataset.mareAppearance === "light", null, { timeout: scaleTimeout(3_000) });
        await page.reload({ waitUntil: "domcontentloaded" });
        await waitForConnected(page, { requireLiveSync: true });
        expect(await page.evaluate(() => document.documentElement.dataset.mareAppearance)).toBe("light");
        await auditAllViewsInTheme("Studio Light");

        await switchShellThemeViaPalette("TUI");
        if ((await page.evaluate(() => document.documentElement.dataset.mareAppearance)) !== "dark") {
          await toggleAppBtn.click();
          await page.waitForFunction(() => document.documentElement.dataset.mareAppearance === "dark", null, { timeout: scaleTimeout(3_000) });
        }
        await auditAllViewsInTheme("TUI Dark");

        if ((await page.evaluate(() => document.documentElement.dataset.mareAppearance)) !== "light") {
          await toggleAppBtn.click();
          await page.waitForFunction(() => document.documentElement.dataset.mareAppearance === "light", null, { timeout: scaleTimeout(3_000) });
        }
        await auditAllViewsInTheme("TUI Light");

        await switchShellThemeViaPalette("Studio");

        for (const vp of [
          { width: 768, height: 800 },
          { width: 1024, height: 844 },
        ]) {
          await page.setViewportSize(vp);
          await page.waitForTimeout(100);
          await inspToggle.click();
          await page.waitForTimeout(100);
          const drawerCheck = await page.evaluate(() => {
            const sbOpen = !document.querySelector("#sessions-sidebar")?.classList.contains("collapsed");
            const inOpen = !document.querySelector("#workbench-inspector")?.classList.contains("collapsed");
            const centerRect = document.querySelector(".workbench-center")?.getBoundingClientRect();
            return { sbOpen, inOpen, centerW: centerRect?.width ?? 0 };
          });
          expect(drawerCheck.sbOpen && drawerCheck.inOpen).toBe(false);
          expect(drawerCheck.centerW).toBeGreaterThanOrEqual(400);
          await page.locator("#workbench-inspector .inspector-close-btn").click();
        }
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.getByRole("button", { name: "Toggle sessions sidebar" }).click().catch(() => {});
        await page
          .waitForFunction(() => !document.querySelector("#sessions-sidebar")?.classList.contains("collapsed"), null, { timeout: scaleTimeout(3_000) })
          .catch(async () => {
            await page.keyboard.press("Control+b");
          });

        const sbFilter = page.locator('input[aria-label="Search sessions"]');
        await sbFilter.waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
        await sbFilter.fill("nomatch-xyz");
        await page.waitForFunction(() => document.body.innerText.includes("No matching sessions"), null, { timeout: scaleTimeout(3_000) });
        await sbFilter.press("Escape");
        expect(await sbFilter.inputValue()).toBe("");

        await sbFilter.fill("nomatch-xyz");
        await page.locator('button[aria-label="New thread"]').click();
        await page.waitForFunction(
          () => (document.querySelector('input[aria-label="Search sessions"]') as HTMLInputElement)?.value === "",
          null,
          { timeout: scaleTimeout(3_000) },
        );

        const sidebarOverlap = await page.evaluate(() => {
          const row = document.querySelector(".session-item.session-row") as HTMLElement | null;
          const time = row?.querySelector(".session-item-time") as HTMLElement | null;
          const acts = row?.querySelector(".session-item-actions") as HTMLElement | null;
          if (!row || !time || !acts) return false;
          const tr = time.getBoundingClientRect();
          const ar = acts.getBoundingClientRect();
          return tr.width > 0 && ar.width > 0 && tr.right > ar.left + 1;
        });
        expect(sidebarOverlap).toBe(false);

        await page.setViewportSize({ width: 1024, height: 844 });
        await page.waitForTimeout(100);
        const idleTitleWidths = await page.evaluate(() =>
          Array.from(document.querySelectorAll(".session-item.session-row .session-item-title")).map((el) =>
            Math.round(el.getBoundingClientRect().width),
          ),
        );
        expect(idleTitleWidths.length).toBeGreaterThan(0);
        expect(idleTitleWidths.every((w) => w >= 120)).toBe(true);
        await page.locator(".session-item.session-row").first().hover();
        await page.waitForTimeout(80);
        const hoverOverlap1024 = await page.evaluate(() => {
          const row = document.querySelector(".session-item.session-row") as HTMLElement | null;
          const title = row?.querySelector(".session-item-title") as HTMLElement | null;
          const time = row?.querySelector(".session-item-time") as HTMLElement | null;
          const acts = row?.querySelector(".session-item-actions") as HTMLElement | null;
          if (!row || !acts) return false;
          const ar = acts.getBoundingClientRect();
          const tr = time?.getBoundingClientRect();
          const titler = title?.getBoundingClientRect();
          return (
            Boolean(tr && tr.width > 0 && ar.width > 0 && tr.right > ar.left + 1) ||
            Boolean(titler && titler.width > 0 && ar.width > 0 && titler.right > ar.left + 1)
          );
        });
        expect(hoverOverlap1024).toBe(false);
        await page.keyboard.press("Control+f");
        await page.locator(".timeline-search-bar").waitFor({ state: "visible", timeout: scaleTimeout(3_000) });
        const searchBarH = await page.evaluate(
          () => Math.round(document.querySelector(".timeline-search-bar")?.getBoundingClientRect().height ?? 0),
        );
        expect(searchBarH).toBeGreaterThan(0);
        expect(searchBarH).toBeLessThanOrEqual(60);
        await page.keyboard.press("Escape");
        await page.setViewportSize({ width: 1440, height: 900 });

        await page.setViewportSize({ width: 1024, height: 420 });
        await textarea.fill("/help");
        await textarea.press("Enter");
        const ovBody = page.locator(".overlay-body");
        await ovBody.waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
        await page.waitForTimeout(100);
        const ovBefore = await page.evaluate(() => {
          const b = document.querySelector(".overlay-body") as HTMLElement;
          return { tabIndex: b.getAttribute("tabindex"), scrollTop: b.scrollTop, scrollH: b.scrollHeight, clientH: b.clientHeight };
        });
        expect(ovBefore.tabIndex).toBe("0");
        expect(ovBefore.scrollH).toBeGreaterThan(ovBefore.clientH);
        await page.keyboard.press("PageDown");
        await page.waitForTimeout(50);
        const ovAfter = await page.evaluate(() => (document.querySelector(".overlay-body") as HTMLElement).scrollTop);
        expect(ovAfter).toBeGreaterThan(ovBefore.scrollTop);
        await page.keyboard.press("Escape");
        await ovBody.waitFor({ state: "hidden", timeout: scaleTimeout(5_000) });
        await page.setViewportSize({ width: 1440, height: 900 });

        await page.locator('button[title="Switch permission preset"]').click();
        await page.locator(".dialog-content button", { hasText: "full-access" }).click();
        await page.locator('[role="dialog"]').waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
        expect(await page.evaluate(() => document.querySelectorAll('[role="dialog"]').length)).toBe(1);
        await page.locator('[role="dialog"] button', { hasText: "No" }).click();
        await page.locator('[role="dialog"]').waitFor({ state: "hidden", timeout: scaleTimeout(5_000) });

        await textarea.fill("/w3-select");
        await page.locator('button[aria-label="Send"]:not([disabled])').click();
        await page.locator('[role="dialog"]').waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
        const selFilter = page.locator('input[aria-label="Filter options"]');
        expect(await selFilter.count()).toBeGreaterThan(0);
        await selFilter.fill("nomatch-option");
        await page.locator(".select-empty-state").waitFor({ state: "visible", timeout: scaleTimeout(3_000) });
        await page.keyboard.press("Escape");
        await page.keyboard.press("Escape");
        await page.locator('[role="dialog"]').waitFor({ state: "hidden", timeout: scaleTimeout(5_000) });

        await textarea.fill("/exit");
        await page.locator('button[aria-label="Send"]:not([disabled])').click();
        await page.waitForFunction(
          () => Array.from(document.querySelectorAll(".toast-item")).some((t) => t.textContent?.toLowerCase().includes("browser tab")),
          null,
          { timeout: scaleTimeout(5_000) },
        );

        await textarea.fill("/mermaid");
        await page.locator('button[aria-label="Send"]:not([disabled])').click();
        await page.waitForFunction(
          () =>
            Array.from(document.querySelectorAll(".toast-item")).some((t) =>
              t.textContent?.includes("Usage: /mermaid [view|on|off|toggle|prefs|copy"),
            ),
          null,
          { timeout: scaleTimeout(5_000) },
        );

        await page.locator(".session-item.session-row .session-item-select", { hasText: "Run W3 multi-tool verification" }).first().click();
        await waitForConnected(page, { requireLiveSync: true });
        await page.waitForFunction(() => document.body.innerText.includes("Updated nested module"), null, { timeout: scaleTimeout(8_000) });
        await clearAllToasts();
        await textarea.fill("/compact");
        await page.locator('button[aria-label="Send"]:not([disabled])').click();
        await page.waitForFunction(
          () =>
            document.body.innerText.includes("Context compacted") ||
            document.body.innerText.includes("Nothing to compact") ||
            Array.from(document.querySelectorAll(".toast-item")).some((t) => t.textContent?.toLowerCase().includes("compact")),
          null,
          { timeout: scaleTimeout(10_000) },
        );
        await page.waitForTimeout(250);
        const compactToasts = await page.evaluate(() =>
          Array.from(document.querySelectorAll(".toast-item .toast-text"))
            .map((t) => t.textContent?.trim() ?? "")
            .filter((txt) => /compact/i.test(txt)),
        );
        expect(compactToasts.length).toBe(1);

        await textarea.fill("/archive");
        await page.locator('button[aria-label="Send"]:not([disabled])').click();
        await page.waitForFunction(
          () => Array.from(document.querySelectorAll(".toast-item")).some((t) => t.textContent?.includes("Archived")),
          null,
          { timeout: scaleTimeout(8_000) },
        );
        const archiveToast = await page.evaluate(
          () => Array.from(document.querySelectorAll(".toast-item")).map((t) => t.textContent ?? "").find((t) => t.includes("Archived")) ?? "",
        );
        expect(archiveToast).not.toContain(".jsonl");
        expect(archiveToast).not.toContain("Ctrl+A");

        await page.locator("#sessions-sidebar button", { hasText: "Plugins" }).click();
        await page.locator('[data-component="plugins-view"]').waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
        await page.locator("#sessions-sidebar button", { hasText: "Settings" }).click();
        await page.locator('[data-component="settings-view"]').waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
        expect(page.url()).toContain("#/settings");

        const settingsFilter = page.locator('input[aria-label="Filter settings"]');
        await settingsFilter.focus();
        await settingsFilter.fill("thinking");
        await settingsFilter.press("Escape");
        expect(await settingsFilter.inputValue()).toBe("");
        await expect(page.locator('[data-component="settings-view"]')).toBeVisible();

        const editedOptInput = page.locator('[data-component="settings-view"] input[aria-label^="Option "]:not([type="checkbox"])').first();
        await editedOptInput.waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
        const editedOptLabel = await editedOptInput.getAttribute("aria-label");
        const origOptVal = await editedOptInput.inputValue();
        await editedOptInput.focus();
        await editedOptInput.fill(origOptVal === "42" ? "43" : "42");
        await editedOptInput.press("Escape");
        const unsavedDlg = page.locator('[data-component="unsaved-settings-dialog"]');
        await unsavedDlg.waitFor({ state: "visible", timeout: scaleTimeout(3_000) });
        await unsavedDlg.getByRole("button", { name: "Keep editing" }).click();
        await unsavedDlg.waitFor({ state: "hidden", timeout: scaleTimeout(3_000) });
        await page.waitForTimeout(50);
        const activeAfterKeep = await page.evaluate(() => ({
          tag: document.activeElement?.tagName,
          ariaLabel: document.activeElement?.getAttribute("aria-label"),
        }));
        expect(activeAfterKeep.tag).toBe("INPUT");
        expect(activeAfterKeep.ariaLabel).toBe(editedOptLabel);
        await page.keyboard.press("Escape");
        await unsavedDlg.waitFor({ state: "visible", timeout: scaleTimeout(3_000) });
        await unsavedDlg.getByRole("button", { name: "Discard changes" }).click();
        await unsavedDlg.waitFor({ state: "hidden", timeout: scaleTimeout(3_000) });
        await page.locator("#main-timeline").waitFor({ state: "visible", timeout: scaleTimeout(5_000) });

        await page.locator("#sessions-sidebar button", { hasText: "Plugins" }).click();
        await page.locator('[data-component="plugins-view"]').waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
        await page.locator("#sessions-sidebar button", { hasText: "Settings" }).click();
        await page.locator('[data-component="settings-view"]').waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
        await page.goBack();
        await page.locator('[data-component="plugins-view"]').waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
        await page.reload({ waitUntil: "domcontentloaded" });
        await waitForConnected(page, { requireLiveSync: true });
        await page.locator('[data-component="plugins-view"]').waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
        await page.locator('button[aria-label="Back to thread"]').click();
        await page.locator("#main-timeline").waitFor({ state: "visible", timeout: scaleTimeout(5_000) });

        await page.setViewportSize({ width: 390, height: 844 });
        await page.waitForTimeout(100);
        await textarea.fill("/exit");
        await page.locator('button[aria-label="Send"]:not([disabled])').click();
        await page.waitForFunction(() => document.querySelectorAll(".toast-item").length >= 1, null, { timeout: scaleTimeout(5_000) });
        await assertToastNoOverlap("Part A 390x844 mobile", false);
        await clearAllToasts();
        await page.setInputFiles('input[type="file"].sr-only', join(harness.wsDir, "attach-note.txt"));
        const rmMobileRect = await page.locator(".composer-attachment-remove").first().boundingBox();
        expect(rmMobileRect).not.toBeNull();
        expect(rmMobileRect!.width).toBeGreaterThanOrEqual(44);
        expect(rmMobileRect!.height).toBeGreaterThanOrEqual(44);
        const mobileOverflow = await page.evaluate(() => ({
          docOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth + 2,
        }));
        expect(mobileOverflow.docOverflow).toBe(false);

        browserErrors.assertNone();
      } finally {
        await context.close();
      }
    } finally {
      harness?.cleanup();
      tempTodo?.cleanup();
    }
  });

  test("verifies mocked RPC checks (panel iframe theme/height, retries, steer, toasts, sensitive options, disconnect banner)", async ({ browser }) => {
    const panelHtml = await buildCiFixturePanelHtml();
    const sockets = new Set<WebSocket>();
    let modelGetCount = 0;
    let mockSubagentStatus: "running" | "completed" = "running";

    const server = await startMockWebUiServer({
      handleHttp: (_req, res, url) => {
        if (url.pathname !== "/panels/ci-fixture.html") return false;
        res.statusCode = 200;
        res.setHeader("content-type", "text/html; charset=utf-8");
        res.setHeader("cache-control", "no-store");
        res.setHeader("x-content-type-options", "nosniff");
        res.setHeader("content-security-policy", "sandbox allow-scripts;");
        res.end(panelHtml);
        return true;
      },
      onWsOpen: (ws) => sockets.add(ws),
      onWsClose: (ws) => sockets.delete(ws),
      onWsMessage: (ws, parsed) => {
        const msg = parsed as { id?: number; method?: string; params?: { line?: string; describe?: boolean } };
        if (!msg.method) return;
        const reply = (result: unknown) => ws.send(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }));
        if (msg.method === "initialize") {
          reply({
            protocol_version: "3.2",
            server: { name: "mare", version: "1.4.0" },
            capabilities: {
              methods: [
                "session.list",
                "session.load",
                "session.list_items",
                "subagent.list",
                "subagent.steer",
                "ui.attach",
                "events.subscribe",
                "llm.list_models",
                "llm.get_model",
                "commands.run",
                "config.describe",
                "options.get",
                "options.set",
                "theme.get",
                "webserver.list_panels",
                "webserver.list_assets",
              ],
              callbacks: { callbacks: true, ui: true, approvals: true },
            },
            session: { session_id: "w3-mock", session_epoch: "ep1", name: "W3 Mock", cwd: "/repo", loaded: true },
          });
        } else if (msg.method === "theme.get") {
          reply({ appearance: "dark", preference: "auto", revision: 1, styles: { MareCodeBlock: { bg: "#111114" } } });
        } else if (msg.method === "session.list") {
          reply({ data: [{ session_id: "w3-mock", name: "W3 Mock", cwd: "/repo", loaded: true }] });
        } else if (msg.method === "ui.attach") {
          reply({ session_id: "w3-mock", session_epoch: "ep1", responder: true, takeover: [], snapshot: { widgets: [], statuses: [], overlays: [] } });
        } else if (msg.method === "events.subscribe") {
          reply({ mode: "live", session_epoch: "ep1", seq: 1 });
        } else if (msg.method === "session.load") {
          reply({ session_id: "w3-mock", session_epoch: "ep1", name: "W3 Mock", cwd: "/repo", loaded: true });
        } else if (msg.method === "session.list_items") {
          reply({
            data: inListOrder(msg, [
              { item_id: "u-w3", type: "user_message", message: { role: "user", content: [{ type: "text", text: "Run task" }] } },
              {
                item_id: "a-fail",
                type: "assistant_message",
                message: {
                  role: "assistant",
                  error: "Transient timeout",
                  content: [
                    { type: "tool_call", id: "tc-sub", name: "subagent_spawn", arguments: {} },
                    {
                      type: "tool_call",
                      id: "tc-mermaid",
                      name: "mermaid",
                      arguments: {
                        source: "flowchart LR\n  LongLeftNodeRouterHandler --> LongMiddleProcessorEngine --> LongRightInspectorWidget",
                      },
                    },
                  ],
                },
              },
              {
                item_id: "tr-sub",
                type: "tool_call",
                tool_call_id: "tc-sub",
                name: "subagent_spawn",
                status: "completed",
                message: { role: "tool_result", tool_call_id: "tc-sub", details: { subagent_id: "sa-mock-1" } },
              },
              {
                item_id: "tr-mermaid",
                type: "tool_call",
                tool_call_id: "tc-mermaid",
                name: "mermaid",
                status: "completed",
                message: {
                  role: "tool_result",
                  tool_call_id: "tc-mermaid",
                  content: [{ type: "text", text: "Rendered diagram" }],
                  details: {},
                },
              },
            ]),
            next_cursor: null,
          });
        } else if (msg.method === "subagent.list") {
          reply({ data: [{ subagent_id: "sa-mock-1", label: "Worker", status: mockSubagentStatus, parent_session_id: "w3-mock" }] });
        } else if (msg.method === "llm.list_models") {
          reply({ data: [{ ref: "no-effort/fast", name: "Fast", ready: true, efforts: [] }] });
        } else if (msg.method === "llm.get_model") {
          modelGetCount += 1;
          reply({ model: { ref: "no-effort/fast", name: "Fast", ready: true, efforts: [] }, effort: null });
        } else if (msg.method === "config.describe") {
          reply({
            options: {
              "proxy.secret": { type: "string", sensitive: true, redacted: false, description: "Editable sensitive field" },
              "auth.token": { type: "string", sensitive: true, redacted: true, effective: "[REDACTED]" },
            },
            warnings: [],
          });
        } else if (msg.method === "options.get") {
          reply(
            msg.params?.describe
              ? {
                  "proxy.secret": { effective: "val1", type: "string", sensitive: true, redacted: false, description: "Editable sensitive field" },
                  "auth.token": { effective: "[REDACTED]", type: "string", sensitive: true, redacted: true },
                }
              : { "proxy.secret": "val1", "auth.token": "[REDACTED]" },
          );
        } else if (msg.method === "webserver.list_assets") {
          reply({
            data: [
              {
                prefix: "/panels",
                plugin: "ci-fixture-panel",
                asset_epoch: "ep1",
                provenance_status: "release_verified",
                release_tag: "v0.1.0",
                source_commit: "abcdef0123456789abcdef0123456789abcdef01",
                commit: "1111111111111111111111111111111111111111",
                locked_commit: "1111111111111111111111111111111111111111",
                dist_digest: `sha256:${"1".repeat(64)}`,
                dirty: false,
                local: false,
              },
            ],
          });
        } else if (msg.method === "webserver.list_panels") {
          reply({
            data: [
              {
                plugin: "ci-fixture-panel",
                panel_id: "overview",
                title: "Inspector Metric Panel",
                slot: "inspector",
                scope: "session",
                entry_url: "/panels/ci-fixture.html",
                ready: true,
                order: 1,
                asset_epoch: "ep1",
                dist_digest: `sha256:${"1".repeat(64)}`,
                provenance: {
                  status: "release_verified",
                  release_tag: "v0.1.0",
                  source_commit: "abcdef0123456789abcdef0123456789abcdef01",
                  commit: "1111111111111111111111111111111111111111",
                  locked_commit: "1111111111111111111111111111111111111111",
                  dirty: false,
                  local: false,
                },
              },
            ],
          });
        } else if (msg.method === "commands.run" && String(msg.params?.line ?? "").trim() === "/retry") {
          ws.send(JSON.stringify({ jsonrpc: "2.0", method: "event", params: { type: "model/changed", session_id: "w3-mock", data: { ref: "no-effort/fast" } } }));
          ws.send(JSON.stringify({ jsonrpc: "2.0", method: "event", params: { type: "model/changed", session_id: "w3-mock", data: { ref: "no-effort/fast" } } }));
          reply({ result: "Retried" });
        } else {
          reply({ data: [] });
        }
      },
    });

    const context = await browser.newContext({ viewport: { width: 1280, height: 860 }, colorScheme: "light" });
    const page = await context.newPage();
    try {
      await page.goto(`${server.baseUrl}/ui/?rpc=ws://127.0.0.1:${server.port}/rpc`, { waitUntil: "domcontentloaded" });
      await waitForConnected(page, { requireLiveSync: true });

      expect(await page.evaluate(() => document.documentElement.dataset.mareAppearance)).toBe("light");

      await page.locator('button[aria-label="Toggle workbench inspector"]').click();
      await page.locator('[role="tab"]', { hasText: "Runtime" }).click();
      await page.locator('[data-panel-launcher="ci-fixture-panel:overview"]').click();
      const iframeLoc = page.locator(".inspector-panel-slot iframe");
      await iframeLoc.waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
      await page.waitForTimeout(150);
      const panelMetrics = await page.evaluate(() => {
        const iframe = document.querySelector(".inspector-panel-slot iframe") as HTMLIFrameElement | null;
        return {
          title: iframe?.getAttribute("title"),
          height: iframe?.getBoundingClientRect().height ?? 0,
        };
      });
      expect(panelMetrics.title).toBe("Inspector Metric Panel");
      expect(panelMetrics.height).toBeGreaterThan(200);
      const panelThemeInfo = await page
        .frameLocator(".inspector-panel-slot iframe")
        .locator('[data-panel-mounted="true"]')
        .evaluate((root) => ({
          appearance: (root as HTMLElement).dataset.themeAppearance,
          panelBg: (root as HTMLElement).style.getPropertyValue("--panel-bg"),
          panelFg: (root as HTMLElement).style.getPropertyValue("--panel-fg"),
        }));
      expect(panelThemeInfo.appearance).toBe("light");
      expect(panelThemeInfo.panelBg).toBe("#f7f7f5");
      expect(panelThemeInfo.panelFg).toBe("#141413");

      const ws = Array.from(sockets)[0]!;
      const countBeforeRetry = modelGetCount;
      await page.locator('button[data-action="retry-turn"]').click();
      await page.waitForTimeout(150);
      expect(modelGetCount - countBeforeRetry).toBeLessThanOrEqual(1);

      await page.locator('[data-component="subagent-run-card"] button', { hasText: "Steer" }).click();
      await page.locator("form.subagent-steer-form input").waitFor({ state: "visible", timeout: scaleTimeout(3_000) });
      mockSubagentStatus = "completed";
      ws.send(JSON.stringify({ jsonrpc: "2.0", method: "event", params: { type: "subagent/completed", session_id: "w3-mock", data: { subagent_id: "sa-mock-1", status: "completed" } } }));
      await page.locator("form.subagent-steer-form").waitFor({ state: "hidden", timeout: scaleTimeout(3_000) });

      await page.keyboard.press("Alt+.");
      await page.waitForFunction(
        () => Array.from(document.querySelectorAll(".toast-item")).some((t) => t.textContent?.includes("does not support reasoning effort")),
        null,
        { timeout: scaleTimeout(3_000) },
      );

      for (let i = 0; i < 3; i++) {
        ws.send(JSON.stringify({ jsonrpc: "2.0", method: "ui.notify", params: { text: "Repeated RPC error", level: "error" } }));
      }
      await page.waitForFunction(() => document.querySelector(".toast-count-badge")?.textContent?.includes("×3"), null, { timeout: scaleTimeout(3_000) });
      const toastOverlap = await page.evaluate(() => {
        const toastEls = [
          document.querySelector(".toast-stack"),
          ...Array.from(document.querySelectorAll(".toast-item")),
        ].filter((el): el is HTMLElement => Boolean(el));
        const targets = [
          document.querySelector("#workbench-inspector .inspector-header"),
          document.querySelector("#workbench-inspector .inspector-close-btn"),
          document.querySelector("#workbench-inspector .segmented-tabs"),
          document.querySelector(".composer-box"),
          document.querySelector('button[aria-label="Send"]'),
        ].filter((el): el is HTMLElement => Boolean(el));
        const overlaps = (a: DOMRect, b: DOMRect) =>
          a.width > 0 && a.height > 0 && b.width > 0 && b.height > 0 &&
          a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
        for (const tEl of toastEls) {
          const sr = tEl.getBoundingClientRect();
          for (const el of targets) {
            if (overlaps(sr, el.getBoundingClientRect())) return true;
          }
        }
        return false;
      });
      expect(toastOverlap).toBe(false);
      await page.locator("textarea#composer-input").fill("check-send-trial");
      await page.locator('button[aria-label="Send"]:not([disabled])').click({ trial: true });
      await page.locator("textarea#composer-input").fill("");

      ws.send(JSON.stringify({ jsonrpc: "2.0", method: "event", params: { type: "compact/started", session_id: "w3-mock", data: { compact_id: "c1" } } }));
      ws.send(JSON.stringify({ jsonrpc: "2.0", method: "event", params: { type: "compact/completed", session_id: "w3-mock", data: { compact_id: "c1", status: "completed", tokens_before: 8000, tokens_after: 2000, summary: "Done" } } }));
      await page.waitForFunction(() => document.body.innerText.includes("Compacted conversation"), null, { timeout: scaleTimeout(5_000) });

      ws.send(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 9901,
          method: "approval.request",
          params: { session_id: "w3-mock", kind: "tool", tool: "bash", cwd: "/repo", command: "ls", proposed_amendment: { argv: ["ls"], cwd: "/repo" } },
        }),
      );
      await page.locator('[data-component="approval-card"]').waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
      const apText = await page.locator('[data-component="approval-card"]').innerText();
      expect((apText.match(/cwd:\s*\/repo/g) ?? []).length).toBe(1);
      expect(apText).toContain("Allow matching requests in this session only");

      await page.locator("#workbench-inspector .inspector-close-btn").click();
      await page.locator('[data-component="tool-card"] .collapsible-trigger', { hasText: "Mermaid diagram" }).click();
      await page.locator('[data-rich-tool="mermaid"] .mermaid-card .mermaid-svg-stage svg').waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
      await page.setViewportSize({ width: 390, height: 844 });
      await page.waitForTimeout(100);
      const richMermaid390 = await page.evaluate(() => {
        const cards = Array.from(document.querySelectorAll('[data-rich-tool="mermaid"] .mermaid-card'));
        return {
          count: cards.length,
          metrics: cards.map((c) => ({
            scrollWidth: c.scrollWidth,
            clientWidth: c.clientWidth,
          })),
        };
      });
      expect(richMermaid390.count).toBeGreaterThanOrEqual(1);
      expect(richMermaid390.metrics.every((m) => m.clientWidth > 0 && m.scrollWidth <= m.clientWidth)).toBe(true);
      await page.setViewportSize({ width: 1280, height: 860 });
      await page.waitForTimeout(100);
      if (await page.evaluate(() => document.querySelector("#sessions-sidebar")?.classList.contains("collapsed"))) {
        await page.getByRole("button", { name: "Toggle sessions sidebar" }).click();
        await page.waitForFunction(() => !document.querySelector("#sessions-sidebar")?.classList.contains("collapsed"), null, { timeout: scaleTimeout(3_000) });
      }

      await page.locator("#sessions-sidebar button", { hasText: "Settings" }).click();
      await page.locator('input[aria-label="Option proxy.secret"]').waitFor({ state: "visible", timeout: scaleTimeout(5_000) });

      ws.close();
      await page.locator(".auth-banner").first().waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
      const authText = await page.locator(".auth-banner").first().innerText();
      expect(authText).toContain("mare web url");
      expect(authText).not.toContain("on 3.1+");
    } finally {
      await context.close();
      await server.close();
    }
  });

  test("verifies search geometry & scroll freedom after match jump", async ({ browser }) => {
    const fillerLines = Array.from({ length: 55 }, (_, i) => `- Detail paragraph ${i + 1}: ensuring tall row layout across wide viewports.`).join("\n");
    const twoTurnItems = [
      { item_id: "u1", type: "user_message", message: { role: "user", content: [{ type: "text", text: "Turn 1 user prompt" }] } },
      { item_id: "a1", type: "assistant_message", message: { role: "assistant", content: [{ type: "text", text: `Start with turn1TopNeedle right here.\n\n${fillerLines}` }] } },
      { item_id: "u2", type: "user_message", message: { role: "user", content: [{ type: "text", text: "Turn 2 user prompt" }] } },
      { item_id: "a2", type: "assistant_message", message: { role: "assistant", content: [{ type: "text", text: `${fillerLines}\n\nEnd with turn2BottomNeedle.` }] } },
    ];
    const longItems = [
      ...twoTurnItems,
      ...Array.from({ length: 8 }, (_, i) => [
        { item_id: `u-extra-${i}`, type: "user_message", message: { role: "user", content: [{ type: "text", text: `Follow-up prompt ${i + 3}` }] } },
        { item_id: `a-extra-${i}`, type: "assistant_message", message: { role: "assistant", content: [{ type: "text", text: `Answer ${i + 3}:\n\n${fillerLines}` }] } },
      ]).flat(),
    ];
    let activeItems = twoTurnItems;

    const server = await startMockWebUiServer({
      onWsMessage: (ws, parsed) => {
        const msg = parsed as { id?: number; method?: string };
        if (!msg.method) return;
        const reply = (result: unknown) => ws.send(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }));
        if (msg.method === "initialize") {
          reply({
            protocol_version: "3.2",
            server: { name: "mare", version: "1.4.0" },
            capabilities: {
              methods: ["session.list", "session.load", "session.list_items", "subagent.list", "ui.attach", "events.subscribe", "llm.list_models", "llm.get_model", "theme.get"],
              callbacks: { callbacks: true, ui: true, approvals: true },
            },
            session: { session_id: "w3-search", session_epoch: "ep1", name: "Search Test", cwd: "/repo", loaded: true },
          });
        } else if (msg.method === "theme.get") {
          reply({ appearance: "dark", preference: "auto", revision: 1, styles: {} });
        } else if (msg.method === "session.list") {
          reply({ data: [{ session_id: "w3-search", name: "Search Test", cwd: "/repo", loaded: true }] });
        } else if (msg.method === "ui.attach") {
          reply({ session_id: "w3-search", session_epoch: "ep1", responder: true, takeover: [], snapshot: { widgets: [], statuses: [], overlays: [] } });
        } else if (msg.method === "events.subscribe") {
          reply({ mode: "live", session_epoch: "ep1", seq: 1 });
        } else if (msg.method === "session.load") {
          reply({ session_id: "w3-search", session_epoch: "ep1", name: "Search Test", cwd: "/repo", loaded: true });
        } else if (msg.method === "session.list_items") {
          reply({ data: inListOrder(msg, activeItems), next_cursor: null });
        } else if (msg.method === "subagent.list" || msg.method === "llm.list_models") {
          reply({ data: [] });
        } else if (msg.method === "llm.get_model") {
          reply({ model: null, effort: null });
        } else {
          reply({ data: [] });
        }
      },
    });

    try {
      activeItems = twoTurnItems;
      for (const vp of [
        { width: 1440, height: 900 },
        { width: 1920, height: 1080 },
      ]) {
        const ctx = await browser.newContext({ viewport: vp });
        const page = await ctx.newPage();
        try {
          await page.goto(`${server.baseUrl}/ui/?rpc=ws://127.0.0.1:${server.port}/rpc`, { waitUntil: "domcontentloaded" });
          await waitForConnected(page, { requireLiveSync: true });
          await page.waitForFunction(() => document.body.innerText.includes("turn2BottomNeedle"), null, { timeout: scaleTimeout(5_000) });
          await page.waitForTimeout(150);

          await page.locator("textarea#composer-input").focus();
          await page.keyboard.press("Control+f");
          const searchInput = page.locator('input[aria-label="Search transcript"]');
          await searchInput.waitFor({ state: "visible", timeout: scaleTimeout(3_000) });
          await searchInput.fill("turn1TopNeedle");
          await page.waitForTimeout(450);

          const geom = await page.evaluate(() => {
            const scroller = document.querySelector(".timeline-scroll");
            const mark = document.querySelector("mark.search-highlight-current");
            if (!scroller || !mark) return null;
            const sr = scroller.getBoundingClientRect();
            const mr = mark.getBoundingClientRect();
            return {
              visible: mr.top >= sr.top - 1 && mr.bottom <= sr.bottom + 1,
            };
          });
          expect(geom, `(${vp.width}x${vp.height})`).not.toBeNull();
          expect(geom!.visible).toBe(true);
        } finally {
          await ctx.close();
        }
      }

      activeItems = longItems;
      const ctxLong = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const pageLong = await ctxLong.newPage();
      try {
        await pageLong.goto(`${server.baseUrl}/ui/?rpc=ws://127.0.0.1:${server.port}/rpc`, { waitUntil: "domcontentloaded" });
        await waitForConnected(pageLong, { requireLiveSync: true });
        await pageLong.waitForFunction(() => document.body.innerText.includes("Follow-up prompt 10"), null, { timeout: scaleTimeout(5_000) });
        await pageLong.waitForTimeout(150);

        await pageLong.locator("textarea#composer-input").focus();
        await pageLong.keyboard.press("Control+f");
        const searchLong = pageLong.locator('input[aria-label="Search transcript"]');
        await searchLong.fill("turn1TopNeedle");
        await pageLong.waitForTimeout(450);

        const atMatchTop = await pageLong.evaluate(() => Math.round(document.querySelector(".timeline-scroll")!.scrollTop));
        const scrollerBox = await pageLong.locator(".timeline-scroll").boundingBox();
        expect(scrollerBox).not.toBeNull();
        await pageLong.mouse.move(scrollerBox!.x + scrollerBox!.width / 2, scrollerBox!.y + scrollerBox!.height / 2);
        await pageLong.mouse.wheel(0, 700);
        await pageLong.waitForTimeout(400);
        const afterWheel = await pageLong.evaluate(() => Math.round(document.querySelector(".timeline-scroll")!.scrollTop));
        expect(afterWheel).toBeGreaterThanOrEqual(atMatchTop + 200);

        await searchLong.fill("turn2BottomNeedle");
        await pageLong.waitForTimeout(400);
        await searchLong.fill("turn1TopNeedle");
        await pageLong.waitForTimeout(450);
        await pageLong.locator(".timeline-scroll").focus();
        await pageLong.keyboard.press("End");
        await pageLong.waitForTimeout(400);
        const afterEnd = await pageLong.evaluate(() => {
          const s = document.querySelector(".timeline-scroll")!;
          return {
            scrollTop: Math.round(s.scrollTop),
            max: Math.round(s.scrollHeight - s.clientHeight),
          };
        });
        expect(Math.abs(afterEnd.max - afterEnd.scrollTop)).toBeLessThanOrEqual(8);

        await searchLong.fill("turn2BottomNeedle");
        await pageLong.waitForTimeout(400);
        await searchLong.fill("turn1TopNeedle");
        await pageLong.waitForTimeout(450);
        await pageLong.locator('button[aria-label="Jump to latest"]').click();
        await pageLong.waitForTimeout(400);
        const afterJump = await pageLong.evaluate(() => {
          const s = document.querySelector(".timeline-scroll")!;
          return {
            scrollTop: Math.round(s.scrollTop),
            max: Math.round(s.scrollHeight - s.clientHeight),
          };
        });
        expect(Math.abs(afterJump.max - afterJump.scrollTop)).toBeLessThanOrEqual(8);
      } finally {
        await ctxLong.close();
      }
    } finally {
      await server.close();
    }
  });

  test("renders approval environment line with truncation tooltip, omits for local, and preserves across reconnect replay", async ({ browser }) => {
    const sockets: WebSocket[] = [];
    const server = await startMockWebUiServer({
      onWsOpen: (ws) => {
        sockets.push(ws);
      },
      onWsMessage: (ws, parsed) => {
        const msg = parsed as { id?: number; method?: string };
        if (!msg.method) return;
        const reply = (result: unknown) => ws.send(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }));
        if (msg.method === "initialize") {
          reply({
            protocol_version: "3.3",
            server: { name: "mare", version: "1.3.0" },
            capabilities: {
              methods: ["session.list", "session.load", "session.list_items", "subagent.list", "ui.attach", "events.subscribe", "llm.list_models", "llm.get_model", "theme.get", "status.get"],
              callbacks: { callbacks: true, ui: true, approvals: true },
            },
            session: { session_id: "env-mock", session_epoch: "ep1", name: "Remote Env Test", cwd: "/repo", loaded: true },
          });
        } else if (msg.method === "theme.get") {
          reply({ appearance: "dark", preference: "auto", revision: 1, styles: {} });
        } else if (msg.method === "session.list") {
          reply({ data: [{ session_id: "env-mock", name: "Remote Env Test", cwd: "/repo", loaded: true }] });
        } else if (msg.method === "ui.attach") {
          reply({ session_id: "env-mock", session_epoch: "ep1", responder: true, takeover: [], snapshot: { widgets: [], statuses: [], overlays: [] } });
        } else if (msg.method === "events.subscribe") {
          reply({ mode: "live", session_epoch: "ep1", seq: 1 });
        } else if (msg.method === "session.load") {
          reply({ session_id: "env-mock", session_epoch: "ep1", name: "Remote Env Test", cwd: "/repo", loaded: true });
        } else if (msg.method === "session.list_items") {
          reply({ data: [], next_cursor: null });
        } else if (msg.method === "status.get") {
          reply({ state: "idle", message: "", cwd: "/repo", seq: 1 });
        } else if (msg.method === "subagent.list" || msg.method === "llm.list_models") {
          reply({ data: [] });
        } else if (msg.method === "llm.get_model") {
          reply({ model: null, effort: null });
        } else {
          reply({ data: [] });
        }
      },
    });

    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const page = await context.newPage();
    try {
      await page.goto(`${server.baseUrl}/ui/?rpc=ws://127.0.0.1:${server.port}/rpc`, { waitUntil: "domcontentloaded" });
      await waitForConnected(page, { requireLiveSync: true });
      const card = page.locator('[data-component="approval-card"]');
      const envRow = page.locator('[data-component="approval-environment"]');

      // Local approval: no environment row and no "local" label.
      sockets[0]!.send(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 9701,
          method: "approval.request",
          params: { session_id: "env-mock", kind: "tool", tool: "bash", cwd: "/repo", command: "pwd" },
        }),
      );
      await card.waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
      expect(await envRow.count()).toBe(0);
      expect(await card.getAttribute("aria-describedby")).toBeNull();
      expect((await card.innerText()).toLowerCase()).not.toContain("local");
      await card.getByRole("button", { name: "Deny" }).click();
      await card.waitFor({ state: "hidden", timeout: scaleTimeout(5_000) });

      // Remote approval with a long environment name: emphasized, truncated with full tooltip, before cwd/command.
      const longEnv = "dev-box-" + "very-long-cluster-segment-".repeat(6) + "end";
      sockets[0]!.send(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 9702,
          method: "approval.request",
          params: { session_id: "env-mock", kind: "tool", tool: "bash", environment: longEnv, cwd: "/home/me/proj", command: "cargo test" },
        }),
      );
      await envRow.waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
      const metrics = await page.evaluate(() => {
        const c = document.querySelector('[data-component="approval-card"]') as HTMLElement;
        const e = document.querySelector('[data-component="approval-environment"]') as HTMLElement;
        const s = e.querySelector("strong") as HTMLElement;
        const cs = getComputedStyle(s);
        const bodyDivs = Array.from(c.querySelectorAll(".approval-body > div"));
        const cmdIdx = bodyDivs.findIndex((d) => d.textContent?.includes("Command"));
        return {
          describedBy: c.getAttribute("aria-describedby"),
          envId: e.id,
          envIdx: bodyDivs.indexOf(e),
          cmdIdx,
          title: s.getAttribute("title"),
          textOverflow: cs.textOverflow,
          fontWeight: Number(cs.fontWeight),
          overflows: s.scrollWidth > s.clientWidth,
        };
      });
      expect(metrics.describedBy).toBe(metrics.envId);
      expect(metrics.envIdx).toBeGreaterThanOrEqual(0);
      expect(metrics.envIdx).toBeLessThan(metrics.cmdIdx);
      expect(metrics.title).toBe(longEnv);
      expect(metrics.textOverflow).toBe("ellipsis");
      expect(metrics.fontWeight).toBeGreaterThanOrEqual(600);
      expect(metrics.overflows).toBe(true);

      // Simulate transport drop and reconnect replay of the pending remote approval.
      sockets[0]!.close();
      await page.waitForFunction(
        () => document.querySelector('[data-component="mare-app"]')?.getAttribute("data-connection-state") !== "connected",
        null,
        { timeout: scaleTimeout(5_000) },
      );
      await waitForConnected(page, { requireLiveSync: true });
      const reconnected = sockets[sockets.length - 1]!;
      reconnected.send(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 9703,
          method: "approval.request",
          params: { session_id: "env-mock", kind: "tool", tool: "bash", environment: "dev-box", cwd: "/home/me/proj", command: "cargo test" },
        }),
      );
      await envRow.waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
      expect((await envRow.textContent())?.trim()).toBe("Environment: dev-box");
    } finally {
      await context.close();
      await server.close();
    }
  });
});
