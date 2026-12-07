import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import { chromium, type Page } from "playwright";
import { buildCiFixturePanelHtml } from "../packages/panel-sdk/fixtures/ci-panel/build";
import { buildWebBuildManifest } from "./gen-web-build-manifest";
import { scaleTimeout, startMareWebHarness } from "./mare-harness";

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) {
    throw new Error(`Assertion failed: ${msg}`);
  }
}

async function waitForConnected(page: Page) {
  await page.waitForSelector('[data-component="mare-app"]');
  await page.waitForFunction(
    () => {
      const app = document.querySelector('[data-component="mare-app"]');
      return (
        app?.getAttribute("data-connection-state") === "connected" &&
        app?.getAttribute("data-sync-state") === "live"
      );
    },
    null,
    { timeout: scaleTimeout(15_000) },
  );
}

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
      {
        name: "read",
        arguments: {
          path: "demo.txt",
        },
      },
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
  {
    text: "Turn 2 conversation message after editing demo.txt.",
  },
  {
    text: "Inspecting and updating src/existing.ts across three edits...",
    tool_calls: [
      {
        name: "read",
        arguments: {
          path: "src/existing.ts",
        },
      },
      {
        name: "edit",
        arguments: {
          path: "src/existing.ts",
          old_string: "a = 1",
          new_string: "a = 10",
        },
      },
      {
        name: "edit",
        arguments: {
          path: "src/existing.ts",
          old_string: "b = 2",
          new_string: "b = 20",
        },
      },
      {
        name: "edit",
        arguments: {
          path: "src/existing.ts",
          old_string: "c = 3",
          new_string: "c = 30",
        },
      },
    ],
  },
  {
    text: "Turn 3 completed updates to existing module.",
  },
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

  assert(
    failures.length === 0,
    `#86 WCAG 2.1 AA contrast failures in ${contextLabel}: ${JSON.stringify(failures.slice(0, 8))}`,
  );
}

async function createTodoFixturePluginDir(): Promise<{ pluginDir: string; cleanup: () => void }> {
  const root = mkdtempSync(join(tmpdir(), "mare-todo-fixture-"));
  const distDir = join(root, "dist");
  mkdirSync(distDir, { recursive: true });
  const sdkEntry = resolve(import.meta.dir, "..", "packages", "panel-sdk", "src", "index.ts");
  const entryTs = join(root, "panel-main.ts");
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
  const buildRes = await Bun.build({
    entrypoints: [entryTs],
    target: "browser",
    format: "iife",
    minify: false,
  });
  if (!buildRes.success || buildRes.outputs.length === 0) {
    rmSync(root, { recursive: true, force: true });
    throw new Error("Failed to bundle todo fixture panel HTML");
  }
  const bundledJs = (await buildRes.outputs[0]!.text()).replace(/<\/script/gi, "<\\/script");
  rmSync(entryTs, { force: true });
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

async function runRealMareW3Suite() {
  console.log("[e2e:w3] Part A: Running live mare + Chromium suite across viewports...");
  const envPluginsDir = process.env.MARE_OFFICIAL_PLUGINS_DIR;
  const envTodoDir = envPluginsDir ? join(envPluginsDir, "todo") : "";
  const useEnvTodo = Boolean(envTodoDir && existsSync(join(envTodoDir, "mare-plugin.toml")));
  const tempTodo = useEnvTodo ? null : await createTodoFixturePluginDir();
  const todoPluginDir = useEnvTodo ? envTodoDir : tempTodo!.pluginDir;
  const hasTodoPlugin = existsSync(join(todoPluginDir, "mare-plugin.toml"));
  assert(hasTodoPlugin, "#101: todo fixture plugin must be available");
  let harness: Awaited<ReturnType<typeof startMareWebHarness>> | null = null;
  let browser: Awaited<ReturnType<typeof chromium.launch>> | null = null;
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

    browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
    page.on("console", (m) => {
      if (m.type() === "error" && !m.text().includes("net::ERR_")) {
        errors.push(`console.error: ${m.text()}`);
      }
    });

    await page.goto(`${harness.baseUrl}/ui/?token=${encodeURIComponent(harness.token)}`, {
      waitUntil: "domcontentloaded",
    });
    await waitForConnected(page);

    // #84 & #85: .sr-only file input tabIndex=-1, second skip-link -> #composer-input, high-contrast focus-visible ring
    const inputProbe = await page.evaluate(() => {
      const fileInp = document.querySelector('input[type="file"].sr-only') as HTMLInputElement | null;
      const skipLinks = Array.from(document.querySelectorAll("a.skip-link")).map((a) => ({
        href: a.getAttribute("href"),
        text: a.textContent?.trim(),
      }));
      return { fileTabIdx: fileInp?.getAttribute("tabindex"), skipLinks };
    });
    assert(inputProbe.fileTabIdx === "-1", `#84: file input must have tabindex=-1, got ${inputProbe.fileTabIdx}`);
    assert(
      inputProbe.skipLinks.some((s) => s.href === "#composer-input"),
      `#84: missing skip link to #composer-input: ${JSON.stringify(inputProbe.skipLinks)}`,
    );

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
    assert(
      afterFocusRing.activeId === "composer-input" &&
        afterFocusRing.borderColor !== beforeFocusRing.borderColor &&
        afterFocusRing.boxShadow !== "none" &&
        afterFocusRing.boxShadow.length > 4 &&
        afterFocusRing.boxShadow !== beforeFocusRing.boxShadow,
      `#85: expected keyboard-focused composer box borderColor & boxShadow to change: before=${JSON.stringify(beforeFocusRing)} after=${JSON.stringify(afterFocusRing)}`,
    );

    // #79: Attach file and verify remove target >= 24x24px on desktop and >= 44x44px on mobile
    await page.setInputFiles('input[type="file"].sr-only', join(harness.wsDir, "attach-note.txt"));
    const rmBtn = page.locator(".composer-attachment-remove").first();
    await rmBtn.waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
    const rmDesktopRect = await rmBtn.boundingBox();
    assert(
      rmDesktopRect && rmDesktopRect.width >= 24 && rmDesktopRect.height >= 24,
      `#79: attachment remove button too small on desktop: ${JSON.stringify(rmDesktopRect)}`,
    );
    await rmBtn.click();
    await rmBtn.waitFor({ state: "hidden", timeout: scaleTimeout(3_000) });

    // #73 & #102: Slash popup excludes TUI-only commands & ranks /tree above /retry
    await textarea.fill("/tree");
    await page.locator("#composer-slash-listbox .slash-item").first().waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
    const slashFirst = await page.locator("#composer-slash-listbox .slash-item").first().innerText();
    assert(slashFirst.includes("/tree"), `#102: expected /tree first in slash popup, got ${slashFirst}`);
    await textarea.fill("/hotkey");
    await page.waitForTimeout(100);
    assert(
      (await page.locator("#composer-slash-listbox .slash-item").count()) === 0,
      "#73: TUI-only /hotkeys must not appear in slash popup",
    );
    await textarea.fill("");

    await page.keyboard.press("Control+k");
    const palInput = page.locator('[data-component="command-palette"] input');
    await palInput.waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
    await palInput.fill("tree");
    await page.waitForTimeout(80);
    const firstPalTitle = await page.locator(".cmd-palette-item .cmd-palette-title").first().innerText();
    assert(firstPalTitle === "/tree", `#102: expected Command Palette top match /tree, got ${firstPalTitle}`);
    await palInput.fill("/hotkeys");
    await page.waitForTimeout(80);
    assert(
      (await page.locator('[data-component="command-palette"] .cmd-palette-item').count()) === 0,
      "#73: TUI-only /hotkeys must not appear in Command Palette",
    );
    await page.keyboard.press("Escape");

    // Switch permission preset to full-access so multi-tool Turn 1 executes without blocking (also exercises #89 single confirm dialog)
    await page.locator('button[title="Switch permission preset"]').click();
    await page.locator('.dialog-content button', { hasText: "full-access" }).click();
    await page.locator('[role="dialog"]').waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
    assert((await page.evaluate(() => document.querySelectorAll('[role="dialog"]').length)) === 1, "#89: expected 1 dialog on full-access confirm");
    await page.locator('[role="dialog"] button', { hasText: "Yes" }).click();
    await page.locator('[role="dialog"]').waitFor({ state: "hidden", timeout: scaleTimeout(5_000) });

    // Submit Turn 1 (triggers write + edit + revert edit + todo_write + bash + mermaid + wide code block)
    await textarea.fill("Run W3 multi-tool verification");
    await page.locator('button[aria-label="Send"]:not([disabled])').waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
    await page.locator('button[aria-label="Send"]').click();
    try {
      await page.waitForFunction(
        () =>
          document.body.innerText.includes("Updated nested module, tracked tasks, and diagram below") &&
          document.querySelector('[data-component="mare-app"]')?.getAttribute("data-busy") === "false",
        null,
        { timeout: scaleTimeout(20_000) },
      );
    } catch {
      const diag = await page.evaluate(() => ({
        busy: document.querySelector('[data-component="mare-app"]')?.getAttribute("data-busy"),
        toasts: Array.from(document.querySelectorAll(".toast-item")).map((t) => t.textContent),
        text: document.body.innerText.slice(0, 1500),
      }));
      throw new Error(`Turn 1 timed out: ${JSON.stringify(diag)}`);
    }

    // #66: Tool headers show workspace-relative path (not leading absolute wsDir prefix)
    const toolTitles = await page.evaluate(() =>
      Array.from(document.querySelectorAll(".collapsible-title")).map((el) => el.textContent ?? ""),
    );
    assert(
      toolTitles.some((t) => t.includes(`Write(${LONG_NESTED_PATH})`) || t.includes("Write(src/")),
      `#66: expected workspace-relative Write header, got ${JSON.stringify(toolTitles)}`,
    );
    assert(
      !toolTitles.some((t) => t.includes(harness.wsDir)),
      `#66: tool header leaked absolute cwd prefix ${harness.wsDir}: ${JSON.stringify(toolTitles)}`,
    );

    // #89 item 2: Wide code block <pre> gets tabIndex=0
    await page.waitForFunction(
      () => {
        const pres = Array.from(document.querySelectorAll('[data-component="code-block"] pre'));
        return pres.some((p) => p.scrollWidth > p.clientWidth && p.getAttribute("tabindex") === "0");
      },
      null,
      { timeout: scaleTimeout(5_000) },
    );

    // #89 item 3: Unbroken todo item wraps without horizontal overflow
    const todoOverflow = await page.evaluate(() => {
      const tl = document.querySelector(".timeline-scroll") as HTMLElement | null;
      return tl ? tl.scrollWidth > tl.clientWidth + 2 : false;
    });
    assert(!todoOverflow, "#89: todo_write long identifier overflowed timeline horizontally");

    // #71: Sequential write + edit + revert edit -> net additions = 3, deletions = 0 (not 5/2!)
    const inspToggle = page.locator('button[aria-label="Toggle workbench inspector"]');
    await inspToggle.click();
    const inspPane = page.locator("#workbench-inspector");
    await inspPane.waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
    const inspChangesText = await inspPane.innerText();
    assert(
      inspChangesText.includes("+3") && !inspChangesText.includes("+5"),
      `#71: expected net +3 additions (write 3 lines, edit reverted), got ${inspChangesText}`,
    );

    // #98: Long diff header path truncates cleanly & inspector close button + Escape work on desktop 1440px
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
        fileText: fileEl?.textContent ?? "",
        closeVisible: closeBtn ? getComputedStyle(closeBtn).display !== "none" : false,
      };
    });
    assert(diffTruncCheck.closeVisible, "#98: inspector-close-btn must be visible at 1440px desktop");
    assert(
      !diffTruncCheck.paneOverflow &&
        !diffTruncCheck.hdrOverflow &&
        diffTruncCheck.hasFileEl &&
        !diffTruncCheck.fileTruncated,
      `#98: diff header overflowed or truncated filename: ${JSON.stringify(diffTruncCheck)}`,
    );

    // Close via Escape while focus is inside #workbench-inspector, reopen, close via X
    await page.locator("#workbench-inspector .inspector-close-btn").focus();
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => document.querySelector("#workbench-inspector")?.classList.contains("collapsed"), null, { timeout: scaleTimeout(3_000) });
    await inspToggle.click();

    // #101: Real mare + real official todo plugin at 1440x900 -> >= 3 full todo cards visible without scrolling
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
        return {
          vh,
          totalCards: itemCards.length,
          visibleCards: visibleCards.length,
          rects: itemCards.map((el) => {
            const r = el.getBoundingClientRect();
            return { top: Math.round(r.top), bottom: Math.round(r.bottom), height: Math.round(r.height) };
          }),
        };
      });
      const todoLayout = { ...hostMetrics, ...frameMetrics };
      assert(
        todoLayout.slotH >= 420 &&
          todoLayout.iframeH >= 380 &&
          todoLayout.totalCards === 5 &&
          todoLayout.visibleCards >= 3,
        `#101: expected >= 3 full todo item cards visible without scrolling in real todo panel, got ${JSON.stringify(todoLayout)}`,
      );
      await page.locator('button[aria-label="Close inspector panel"]').click();
      await page.locator('#workbench-inspector [role="tab"]', { hasText: "Changes" }).click();
    }

    await page.locator("#workbench-inspector .inspector-close-btn").click();
    await page.waitForFunction(() => document.querySelector("#workbench-inspector")?.classList.contains("collapsed"), null, { timeout: scaleTimeout(3_000) });

    // Submit Turn 2 (edit demo.txt with 2 occurrences of editUniqueNeedle)
    await textarea.fill("Edit demo.txt");
    await page.locator('button[aria-label="Send"]:not([disabled])').click();
    await page.waitForFunction(
      () =>
        document.body.innerText.includes("Turn 2 conversation message after editing demo.txt.") &&
        document.querySelector('[data-component="mare-app"]')?.getAttribute("data-busy") === "false",
      null,
      { timeout: scaleTimeout(15_000) },
    );

    // #67: Ctrl+F transcript search highlights <mark class="search-highlight"> and auto-expands collapsed ToolCard / ReasoningBlock
    await textarea.focus();
    await page.keyboard.press("Control+f");
    const searchInput = page.locator('input[aria-label="Search transcript"]');
    await searchInput.waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
    await searchInput.fill("reasoningMatchToken");
    await page.waitForFunction(() => document.querySelectorAll("mark.search-highlight").length > 0, null, { timeout: scaleTimeout(5_000) });
    const autoExpandedCount = await page.evaluate(
      () => Array.from(document.querySelectorAll('.collapsible-trigger[aria-expanded="true"]')).length,
    );
    assert(autoExpandedCount >= 1, "#67: matching collapsed block did not auto-expand during transcript search");

    // #67 multi-hit collapsed edit tool: 2 diff hits -> "1 of 2", 2 <mark> nodes, Next -> "2 of 2"
    await searchInput.fill("editUniqueNeedle");
    try {
      await page.waitForFunction(
        () =>
          document.querySelector('[data-component="search-match-count"]')?.textContent?.trim() === "1 of 2" &&
          document.querySelectorAll("mark.search-highlight").length === 2,
        null,
        { timeout: scaleTimeout(5_000) },
      );
    } catch {
      const diag = await page.evaluate(() => ({
        count: document.querySelector('[data-component="search-match-count"]')?.textContent?.trim(),
        marks: Array.from(document.querySelectorAll("mark.search-highlight")).map((m) => m.textContent),
        timelineText: document.querySelector("#main-timeline")?.textContent?.slice(-800),
      }));
      throw new Error(`#67 editUniqueNeedle mismatch: ${JSON.stringify(diag)}`);
    }
    const firstMarkActive = await page.evaluate(() => {
      const marks = Array.from(document.querySelectorAll("mark.search-highlight"));
      return marks.length === 2 && marks[0]!.classList.contains("search-highlight-current");
    });
    assert(firstMarkActive, "#67: expected first <mark> of 2 edit diff matches to carry search-highlight-current");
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
    assert(secondMarkActive, "#67: clicking Next did not advance search-highlight-current to 2nd mark");
    await page.keyboard.press("Escape");

    // Submit Turn 3 (1 read + 3 edits on src/existing.ts) & verify #66/#67 split-path search parity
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
      return { txt, total, primaryMarks, splitStarts, splitConts };
    });
    assert(
      splitPathAudit.total >= 8 &&
        splitPathAudit.primaryMarks === splitPathAudit.total &&
        splitPathAudit.splitStarts === 4 &&
        splitPathAudit.splitConts === 4,
      `#66/#67 src/existing.ts split-path highlight mismatch: ${JSON.stringify(splitPathAudit)}`,
    );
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
      assert(curCheck, `#66/#67 Next match stalled or missed split continuation at step ${step}`);
    }
    await page.keyboard.press("Escape");

    // #72: Assert .toast-stack / .toast-item never overlap #workbench-inspector controls, Ctrl+F search bar, or composer Send across viewports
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
          for (const el of [
            document.querySelector(".composer-box"),
            document.querySelector('button[aria-label="Send"]'),
          ]) {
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
      assert(
        overlap.toastCount >= 1 && overlap.hits.length === 0,
        `#72 toast overlap in ${label}: ${JSON.stringify(overlap)}`,
      );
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

    // #88 & #72: FIFO toast bursts (6 & 8 toasts) + /theme nonexistent_xyz single upgraded error toast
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
    await page.locator('#workbench-inspector button', { hasText: "Expand all" }).waitFor({ state: "visible", timeout: scaleTimeout(3_000) });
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

    // #66 at 768px: "Write(" stays visible (.change-path-prefix) & long filename ellipsizes cleanly without hard clipping
    const toolPath768 = await page.evaluate(() => {
      const titles = Array.from(document.querySelectorAll(".collapsible-title.change-path"));
      const writeTitle = titles.find((el) => el.textContent?.includes("Write(")) as HTMLElement | undefined;
      if (!writeTitle) return null;
      const prefix = writeTitle.querySelector(".change-path-prefix") as HTMLElement | null;
      const dir = writeTitle.querySelector(".change-path-dir") as HTMLElement | null;
      const file = writeTitle.querySelector(".change-path-file") as HTMLElement | null;
      const titleRect = writeTitle.getBoundingClientRect();
      const prefixRect = prefix?.getBoundingClientRect();
      const fileRect = file?.getBoundingClientRect();
      const fileCs = file ? getComputedStyle(file) : null;
      return {
        prefixText: prefix?.textContent ?? "",
        prefixWidth: prefixRect?.width ?? 0,
        dirText: dir?.textContent ?? "",
        fileText: file?.textContent ?? "",
        fileOverflowCss: fileCs ? `${fileCs.overflowX}/${fileCs.textOverflow}` : "",
        fileFitsTitle: fileRect ? fileRect.right <= titleRect.right + 1 : false,
      };
    });
    assert(
      toolPath768 &&
        toolPath768.prefixText === "Write(" &&
        toolPath768.prefixWidth > 20 &&
        toolPath768.fileOverflowCss === "hidden/ellipsis" &&
        toolPath768.fileFitsTitle,
      `#66 at 768px: Write( prefix disappeared or filename hard-clipped: ${JSON.stringify(toolPath768)}`,
    );

    // #66 & #100 at 390x844 while Turn 1 (Write + mermaid) is active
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
    assert(
      toolPath390 &&
        toolPath390.prefixText === "Write(" &&
        toolPath390.prefixWidth > 20 &&
        toolPath390.fileOverflowCss === "hidden/ellipsis" &&
        toolPath390.fileFitsTitle,
      `#66 at 390px: Write( prefix disappeared or filename hard-clipped: ${JSON.stringify(toolPath390)}`,
    );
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
    assert(
      !mermaid390.docOverflow && mermaid390.mermaidCount >= 1 && !mermaid390.mermaidOverflow,
      `#100 at 390px: mermaid/doc overflow on Turn 1: ${JSON.stringify(mermaid390)}`,
    );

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
    assert(
      JSON.stringify(burst6Texts) === JSON.stringify([
        "burst toast 1",
        "burst toast 2",
        "burst toast 3",
        "burst toast 4",
        "burst toast 5",
      ]),
      `#88: burst6 must keep 1..5 visible without evicting #1, got ${JSON.stringify(burst6Texts)}`,
    );
    await page.locator(".toast-item .toast-dismiss").first().click();
    await page.waitForTimeout(60);
    const burst6After = await page.evaluate(() =>
      Array.from(document.querySelectorAll(".toast-item .toast-text")).map((el) => el.textContent?.trim()),
    );
    assert(
      JSON.stringify(burst6After) === JSON.stringify([
        "burst toast 2",
        "burst toast 3",
        "burst toast 4",
        "burst toast 5",
        "burst toast 6",
      ]),
      `#88: burst6 after dismiss must dequeue #6 at bottom, got ${JSON.stringify(burst6After)}`,
    );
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
    assert(
      JSON.stringify(revealed8) === JSON.stringify(["fifo8 toast 6", "fifo8 toast 7", "fifo8 toast 8"]),
      `#88: burst8 FIFO dequeue order failed, got ${JSON.stringify(revealed8)}`,
    );
    await clearAllToasts();

    // #72: With fresh toasts + inspector open, verify Ctrl+F search bar and #/settings clear .toast-stack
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
    await page.waitForFunction(
      () => document.querySelectorAll(".toast-item.error").length >= 1,
      null,
      { timeout: scaleTimeout(5_000) },
    );
    await page.waitForTimeout(150);
    const themeErrToasts = await page.evaluate(() =>
      Array.from(document.querySelectorAll(".toast-item")).map((el) => ({
        cls: el.className,
        text: el.querySelector(".toast-text")?.textContent?.trim() ?? el.textContent?.trim(),
      })),
    );
    const matchingThemeToasts = themeErrToasts.filter((t) => t.text?.includes("nonexistent_xyz"));
    assert(
      matchingThemeToasts.length === 1 && matchingThemeToasts[0]!.cls.includes("error"),
      `#72: /theme nonexistent_xyz must upgrade warning->error into 1 error toast, got ${JSON.stringify(themeErrToasts)}`,
    );
    await clearAllToasts();

    // #74 & #86: Comprehensive WCAG 2.1 AA contrast audit across Studio Dark, Studio Light, TUI Dark, and TUI Light
    const toggleAppBtn = page.locator('button[title="Toggle appearance"]');
    await toggleAppBtn.waitFor({ state: "visible", timeout: scaleTimeout(5_000) });

    const auditAllViewsInTheme = async (themeLabel: string) => {
      // Workbench (with Inspector Runtime open if todo plugin present so .panel-pill-info is scanned)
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

      // Command Palette
      await page.keyboard.press("Control+k");
      await page.locator('[data-component="command-palette"]').waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
      await scanWcagContrast(page, `${themeLabel} / Command Palette`);
      await page.keyboard.press("Escape");
      await page.locator('[data-component="command-palette"]').waitFor({ state: "hidden", timeout: scaleTimeout(5_000) });

      // Model Picker
      await page.locator('button[title="Select model and reasoning effort"]').click();
      await page.locator('[role="dialog"]').waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
      await scanWcagContrast(page, `${themeLabel} / Model Picker`);
      await page.keyboard.press("Escape");
      await page.locator('[role="dialog"]').waitFor({ state: "hidden", timeout: scaleTimeout(5_000) });

      // Plugins & Settings
      await page.locator("#sessions-sidebar button", { hasText: "Plugins" }).click();
      await page.locator('[data-component="plugins-view"]').waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
      await scanWcagContrast(page, `${themeLabel} / Plugins`);

      await page.locator("#sessions-sidebar button", { hasText: "Settings" }).click();
      await page.locator('[data-component="settings-view"]').waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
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

    // 1. Studio Dark
    if ((await page.evaluate(() => document.documentElement.dataset.mareAppearance)) !== "dark") {
      await toggleAppBtn.click();
      await page.waitForFunction(() => document.documentElement.dataset.mareAppearance === "dark", null, { timeout: scaleTimeout(3_000) });
    }
    await auditAllViewsInTheme("Studio Dark");

    // 2. Studio Light + reload persistence (#74)
    await toggleAppBtn.click();
    await page.waitForFunction(() => document.documentElement.dataset.mareAppearance === "light", null, { timeout: scaleTimeout(3_000) });
    await page.reload({ waitUntil: "domcontentloaded" });
    await waitForConnected(page);
    const appLightAfterReload = await page.evaluate(() => document.documentElement.dataset.mareAppearance);
    assert(appLightAfterReload === "light", `#74: light mode did not persist after reload: ${appLightAfterReload}`);
    await auditAllViewsInTheme("Studio Light");

    // 3. TUI Dark
    await switchShellThemeViaPalette("TUI");
    if ((await page.evaluate(() => document.documentElement.dataset.mareAppearance)) !== "dark") {
      await toggleAppBtn.click();
      await page.waitForFunction(() => document.documentElement.dataset.mareAppearance === "dark", null, { timeout: scaleTimeout(3_000) });
    }
    await auditAllViewsInTheme("TUI Dark");

    // 4. TUI Light
    if ((await page.evaluate(() => document.documentElement.dataset.mareAppearance)) !== "light") {
      await toggleAppBtn.click();
      await page.waitForFunction(() => document.documentElement.dataset.mareAppearance === "light", null, { timeout: scaleTimeout(3_000) });
    }
    await auditAllViewsInTheme("TUI Light");

    // Restore Studio theme for remaining checks
    await switchShellThemeViaPalette("Studio");

    // #56: Responsive 768x800 & 1024x844 mutual exclusion keeps center comfortably wide
    for (const vp of [{ width: 768, height: 800 }, { width: 1024, height: 844 }]) {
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
      assert(!(drawerCheck.sbOpen && drawerCheck.inOpen), `#56: both drawers stayed open at ${vp.width}px`);
      assert(drawerCheck.centerW >= 400, `#56: center squeezed to ${drawerCheck.centerW}px at ${vp.width}px`);
      await page.locator("#workbench-inspector .inspector-close-btn").click();
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByRole("button", { name: "Toggle sessions sidebar" }).click().catch(() => {});
    await page.waitForFunction(() => !document.querySelector("#sessions-sidebar")?.classList.contains("collapsed"), null, { timeout: scaleTimeout(3_000) }).catch(async () => {
      await page.keyboard.press("Control+b");
    });

    // #78 & #79: Sidebar filter Escape, No matching sessions, New thread clears filter, non-overlapping actions
    const sbFilter = page.locator('input[aria-label="Search sessions"]');
    await sbFilter.waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
    await sbFilter.fill("nomatch-xyz");
    await page.waitForFunction(() => document.body.innerText.includes("No matching sessions"), null, { timeout: scaleTimeout(3_000) });
    await sbFilter.press("Escape");
    assert((await sbFilter.inputValue()) === "", "#78: Escape must clear sidebar filter");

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
    assert(!sidebarOverlap, "#79: session-item-actions overlapped session-item-time/diff");

    // #79 & search bar height at 1024px: idle title >= 120px, zero overlap on hover, single-row search bar <= 60px
    await page.setViewportSize({ width: 1024, height: 844 });
    await page.waitForTimeout(100);
    const idleTitleWidths = await page.evaluate(() =>
      Array.from(document.querySelectorAll(".session-item.session-row .session-item-title")).map((el) =>
        Math.round(el.getBoundingClientRect().width),
      ),
    );
    assert(
      idleTitleWidths.length > 0 && idleTitleWidths.every((w) => w >= 120),
      `#79: expected idle sidebar title width >= 120px at 1024px, got ${JSON.stringify(idleTitleWidths)}`,
    );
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
        (tr && tr.width > 0 && ar.width > 0 && tr.right > ar.left + 1) ||
        (titler && titler.width > 0 && ar.width > 0 && titler.right > ar.left + 1)
      );
    });
    assert(!hoverOverlap1024, "#79: hovered session-item-actions overlapped title/time/diff at 1024px");
    await page.keyboard.press("Control+f");
    await page.locator(".timeline-search-bar").waitFor({ state: "visible", timeout: scaleTimeout(3_000) });
    const searchBarH = await page.evaluate(
      () => Math.round(document.querySelector(".timeline-search-bar")?.getBoundingClientRect().height ?? 0),
    );
    assert(searchBarH > 0 && searchBarH <= 60, `Expected single-row search bar <= 60px, got ${searchBarH}px`);
    await page.keyboard.press("Escape");
    await page.setViewportSize({ width: 1440, height: 900 });

    // #89 item 1: Scrollable overlay-body tabIndex=0 + PageDown (use /help at compact height so it overflows)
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
    assert(ovBefore.tabIndex === "0" && ovBefore.scrollH > ovBefore.clientH, `#89: overlay-body must be scrollable with tabindex=0: ${JSON.stringify(ovBefore)}`);
    await page.keyboard.press("PageDown");
    await page.waitForTimeout(50);
    const ovAfter = await page.evaluate(() => (document.querySelector(".overlay-body") as HTMLElement).scrollTop);
    assert(ovAfter > ovBefore.scrollTop, `#89: PageDown should scroll overlay-body (${ovBefore.scrollTop} -> ${ovAfter})`);
    await page.keyboard.press("Escape");
    await ovBody.waitFor({ state: "hidden", timeout: scaleTimeout(5_000) });
    await page.setViewportSize({ width: 1440, height: 900 });

    // #89 item 9: Permission picker -> full-access -> single dialog count (never 2!)
    await page.locator('button[title="Switch permission preset"]').click();
    await page.locator('.dialog-content button', { hasText: "full-access" }).click();
    await page.locator('[role="dialog"]').waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
    const stackedDialogs = await page.evaluate(() => document.querySelectorAll('[role="dialog"]').length);
    assert(stackedDialogs === 1, `#89: expected exactly 1 dialog during full-access confirm, got ${stackedDialogs}`);
    await page.locator('[role="dialog"] button', { hasText: "No" }).click();
    await page.locator('[role="dialog"]').waitFor({ state: "hidden", timeout: scaleTimeout(5_000) });

    // #100: Searchable ui.select 0-match empty state
    await textarea.fill("/w3-select");
    await page.locator('button[aria-label="Send"]:not([disabled])').click();
    try {
      await page.locator('[role="dialog"]').waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
    } catch {
      const selDiag = await page.evaluate(() => ({
        val: (document.querySelector("textarea#composer-input") as HTMLTextAreaElement)?.value,
        toasts: Array.from(document.querySelectorAll(".toast-item")).map((t) => t.textContent),
        sync: document.querySelector('[data-component="mare-app"]')?.getAttribute("data-sync-state"),
        responder: document.querySelector('[data-component="readonly-banner"]') !== null,
      }));
      throw new Error(`#100 /w3-select failed: ${JSON.stringify(selDiag)}`);
    }
    const selFilter = page.locator('input[aria-label="Filter options"]');
    if ((await selFilter.count()) === 0) {
      const dlgDiag = await page.locator('[role="dialog"]').innerText();
      throw new Error(`#100: expected Filter options input in dialog: ${dlgDiag}`);
    }
    await selFilter.fill("nomatch-option");
    await page.locator(".select-empty-state").waitFor({ state: "visible", timeout: scaleTimeout(3_000) });
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await page.locator('[role="dialog"]').waitFor({ state: "hidden", timeout: scaleTimeout(5_000) });

    // #94: Live /compact, /exit, bare /mermaid, /archive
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

    // Run on session 1 with turns -> /compact and /archive
    await page.locator(".session-item.session-row .session-item-select", { hasText: "Run W3 multi-tool verification" }).first().click();
    await waitForConnected(page);
    await page.waitForFunction(
      () => document.body.innerText.includes("Updated nested module"),
      null,
      { timeout: scaleTimeout(8_000) },
    );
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
    assert(
      compactToasts.length === 1,
      `#94/#72: /compact in real mare emitted ${compactToasts.length} compaction toasts (expected 1): ${JSON.stringify(compactToasts)}`,
    );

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
    assert(!archiveToast.includes(".jsonl") && !archiveToast.includes("Ctrl+A"), `#94: raw .jsonl/Ctrl+A leaked in /archive toast: ${archiveToast}`);

    // #75 & #76: URL hash routing & unsaved Settings dialog
    await page.locator("#sessions-sidebar button", { hasText: "Plugins" }).click();
    await page.locator('[data-component="plugins-view"]').waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
    await page.locator("#sessions-sidebar button", { hasText: "Settings" }).click();
    await page.locator('[data-component="settings-view"]').waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
    assert(page.url().includes("#/settings"), `#75: expected #/settings URL, got ${page.url()}`);

    const settingsFilter = page.locator('input[aria-label="Filter settings"]');
    await settingsFilter.focus();
    await settingsFilter.fill("thinking");
    await settingsFilter.press("Escape");
    assert((await settingsFilter.inputValue()) === "", "#76: Escape in Settings filter must clear filter");
    assert(await page.locator('[data-component="settings-view"]').isVisible(), "#76: SettingsView stayed open after filter Escape");

    // #76: Editing a Settings input, pressing Escape, and clicking "Keep editing" restores focus to that exact <input> in Chromium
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
    assert(
      activeAfterKeep.tag === "INPUT" && activeAfterKeep.ariaLabel === editedOptLabel,
      `#76: Keep editing must restore focus to ${editedOptLabel}, got ${JSON.stringify(activeAfterKeep)}`,
    );
    await page.keyboard.press("Escape");
    await unsavedDlg.waitFor({ state: "visible", timeout: scaleTimeout(3_000) });
    await unsavedDlg.getByRole("button", { name: "Discard changes" }).click();
    await unsavedDlg.waitFor({ state: "hidden", timeout: scaleTimeout(3_000) });
    await page.locator("#main-timeline").waitFor({ state: "visible", timeout: scaleTimeout(5_000) });

    // Browser Back pops #/settings -> #/plugins, then reload preserves #/plugins
    await page.locator("#sessions-sidebar button", { hasText: "Plugins" }).click();
    await page.locator('[data-component="plugins-view"]').waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
    await page.locator("#sessions-sidebar button", { hasText: "Settings" }).click();
    await page.locator('[data-component="settings-view"]').waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
    await page.goBack();
    await page.locator('[data-component="plugins-view"]').waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
    await page.reload({ waitUntil: "domcontentloaded" });
    await waitForConnected(page);
    await page.locator('[data-component="plugins-view"]').waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
    await page.locator('button[aria-label="Back to thread"]').click();
    await page.locator("#main-timeline").waitFor({ state: "visible", timeout: scaleTimeout(5_000) });

    // #100 & #79 mobile 390x844: attachment remove target >= 44px, zero horizontal overflow, and toast clears header/composer
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(100);
    await textarea.fill("/exit");
    await page.locator('button[aria-label="Send"]:not([disabled])').click();
    await page.waitForFunction(() => document.querySelectorAll(".toast-item").length >= 1, null, { timeout: scaleTimeout(5_000) });
    await assertToastNoOverlap("Part A 390x844 mobile", false);
    await clearAllToasts();
    await page.setInputFiles('input[type="file"].sr-only', join(harness.wsDir, "attach-note.txt"));
    const rmMobileRect = await page.locator(".composer-attachment-remove").first().boundingBox();
    assert(
      rmMobileRect && rmMobileRect.width >= 44 && rmMobileRect.height >= 44,
      `#79: mobile attachment remove button < 44x44: ${JSON.stringify(rmMobileRect)}`,
    );
    const mobileOverflow = await page.evaluate(() => ({
      docOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth + 2,
    }));
    assert(!mobileOverflow.docOverflow, `#100: mobile overflow detected: ${JSON.stringify(mobileOverflow)}`);

    assert(errors.length === 0, `Unexpected browser errors in Part A: ${errors.join(" | ")}`);
    console.log("[e2e:w3] Part A real mare suite passed!");
  } finally {
    await browser?.close();
    harness?.cleanup();
    tempTodo?.cleanup();
  }
}

async function runMockedW3Suite() {
  console.log("[e2e:w3] Part B: Running mocked RPC Chromium checks for #72, #74 auto-light, #81, #82, #88, #89, #91, #94, #100, #101...");
  const distDir = resolve(import.meta.dir, "..", "plugins", "web-ui", "dist");
  const MIME: Record<string, string> = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".svg": "image/svg+xml",
    ".json": "application/json",
  };
  const panelHtml = await buildCiFixturePanelHtml();
  const sockets = new Set<any>();
  const rpcLog: any[] = [];
  let modelGetCount = 0;
  let mockSubagentStatus: "running" | "completed" = "running";

  const server = Bun.serve({
    port: 0,
    fetch(req, srv) {
      const u = new URL(req.url);
      if (u.pathname === "/rpc") {
        if (srv.upgrade(req)) return undefined;
        return new Response("upgrade failed", { status: 400 });
      }
      if (u.pathname === "/panels/ci-fixture.html") {
        return new Response(panelHtml, {
          headers: {
            "content-type": "text/html; charset=utf-8",
            "cache-control": "no-store",
            "x-content-type-options": "nosniff",
            "content-security-policy": "sandbox allow-scripts;",
          },
        });
      }
      const rel = u.pathname === "/ui" || u.pathname === "/ui/" ? "index.html" : u.pathname.replace(/^\/ui\//, "");
      const filePath = resolve(distDir, rel);
      if (!filePath.startsWith(distDir) || !existsSync(filePath)) {
        return new Response("Not found", { status: 404 });
      }
      return new Response(readFileSync(filePath), {
        headers: { "content-type": MIME[extname(filePath)] ?? "application/octet-stream" },
      });
    },
    websocket: {
      open(ws) {
        sockets.add(ws);
      },
      close(ws) {
        sockets.delete(ws);
      },
      message(ws, raw) {
        const msg = JSON.parse(String(raw));
        rpcLog.push(msg);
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
          reply({
            session_id: "w3-mock",
            session_epoch: "ep1",
            responder: true,
            takeover: [],
            snapshot: { widgets: [], statuses: [], overlays: [] },
          });
        } else if (msg.method === "events.subscribe") {
          reply({ mode: "live", session_epoch: "ep1", seq: 1 });
        } else if (msg.method === "session.load") {
          reply({
            session_id: "w3-mock",
            session_epoch: "ep1",
            name: "W3 Mock",
            cwd: "/repo",
            loaded: true,
          });
        } else if (msg.method === "session.list_items") {
          reply({
            data: [
              {
                item_id: "u-w3",
                type: "user_message",
                message: { role: "user", content: [{ type: "text", text: "Run task" }] },
              },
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
                        source:
                          "flowchart LR\n  LongLeftNodeRouterHandler --> LongMiddleProcessorEngine --> LongRightInspectorWidget",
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
            ],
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
          reply({ "proxy.secret": "val1", "auth.token": "[REDACTED]" });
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
    },
  });

  const browser = await chromium.launch({ headless: true });
  try {
    // #74: Emulate OS prefers-color-scheme: light -> initial auto mode renders light appearance
    const context = await browser.newContext({
      viewport: { width: 1280, height: 860 },
      colorScheme: "light",
    });
    const page = await context.newPage();
    await page.goto(`http://127.0.0.1:${server.port}/ui/?rpc=ws://127.0.0.1:${server.port}/rpc`, { waitUntil: "domcontentloaded" });
    await waitForConnected(page);

    const autoLight = await page.evaluate(() => document.documentElement.dataset.mareAppearance);
    assert(autoLight === "light", `#74: OS prefers-color-scheme: light must apply when preference=auto, got ${autoLight}`);

    // #101: Open Inspector Runtime -> launch panel -> iframe has descriptive title, height > 200px, and light appearance tokens!
    await page.locator('button[aria-label="Toggle workbench inspector"]').click();
    await page.locator('[role="tab"]', { hasText: "Runtime" }).click();
    await page.locator('[data-panel-launcher="ci-fixture-panel:overview"]').click();
    const iframeLoc = page.locator('.inspector-panel-slot iframe');
    try {
      await iframeLoc.waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
    } catch {
      const slotDiag = await page.evaluate(() => ({
        slotHtml: document.querySelector(".inspector-panel-slot")?.innerHTML ?? "MISSING_SLOT",
        unavail: document.querySelector('[data-component="panel-unavailable"]')?.getAttribute("data-panel-unavailable-reason"),
        err: document.querySelector('[data-component="panel-error"]')?.textContent,
      }));
      throw new Error(`#101 panel iframe not mounted: ${JSON.stringify(slotDiag)}`);
    }
    await page.waitForTimeout(150);
    const panelMetrics = await page.evaluate(() => {
      const iframe = document.querySelector(".inspector-panel-slot iframe") as HTMLIFrameElement | null;
      return {
        title: iframe?.getAttribute("title"),
        height: iframe?.getBoundingClientRect().height ?? 0,
      };
    });
    assert(panelMetrics.title === "Inspector Metric Panel", `#101: missing iframe title: ${panelMetrics.title}`);
    assert(panelMetrics.height > 200, `#101: inspector panel iframe height <= 200px (${panelMetrics.height})`);
    const panelThemeInfo = await page
      .frameLocator(".inspector-panel-slot iframe")
      .locator("[data-panel-mounted=\"true\"]")
      .evaluate((root) => ({
        appearance: (root as HTMLElement).dataset.themeAppearance,
        panelBg: (root as HTMLElement).style.getPropertyValue("--panel-bg"),
        panelFg: (root as HTMLElement).style.getPropertyValue("--panel-fg"),
      }));
    assert(
      panelThemeInfo.appearance === "light" && panelThemeInfo.panelBg === "#f7f7f5" && panelThemeInfo.panelFg === "#141413",
      `#101: panel iframe did not receive light theme tokens: ${JSON.stringify(panelThemeInfo)}`,
    );

    // #89 Retry button on failed turn + Subagent steer closes when completed + #100 /retry coalesces llm.get_model
    const ws = Array.from(sockets)[0]!;
    const countBeforeRetry = modelGetCount;
    await page.locator('button[data-action="retry-turn"]').click();
    await page.waitForTimeout(150);
    assert(modelGetCount - countBeforeRetry <= 1, `#100: expected <=1 llm.get_model during /retry, got ${modelGetCount - countBeforeRetry}`);

    // #89 item 8: Subagent Steer closes when subagent finishes
    await page.locator('[data-component="subagent-run-card"] button', { hasText: "Steer" }).click();
    await page.locator('form.subagent-steer-form input').waitFor({ state: "visible", timeout: scaleTimeout(3_000) });
    mockSubagentStatus = "completed";
    ws.send(JSON.stringify({ jsonrpc: "2.0", method: "event", params: { type: "subagent/completed", session_id: "w3-mock", data: { subagent_id: "sa-mock-1", status: "completed" } } }));
    await page.locator('form.subagent-steer-form').waitFor({ state: "hidden", timeout: scaleTimeout(3_000) });

    // #82: Alt+. when model has no efforts displays helpful toast
    await page.keyboard.press("Alt+.");
    await page.waitForFunction(
      () => Array.from(document.querySelectorAll(".toast-item")).some((t) => t.textContent?.includes("does not support reasoning effort")),
      null,
      { timeout: scaleTimeout(3_000) },
    );

    // #72 & #88: Toast deduplication + overflow badge + non-overlap with inspector controls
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
    assert(!toastOverlap, "#72: toast-stack/toast-item overlapped inspector header or composer Send");
    await page.locator("textarea#composer-input").fill("check-send-trial");
    await page.locator('button[aria-label="Send"]:not([disabled])').click({ trial: true });
    await page.locator("textarea#composer-input").fill("");

    // #94: compact/started -> compact/completed surfaces compaction banner & toast
    ws.send(JSON.stringify({ jsonrpc: "2.0", method: "event", params: { type: "compact/started", session_id: "w3-mock", data: { compact_id: "c1" } } }));
    ws.send(JSON.stringify({ jsonrpc: "2.0", method: "event", params: { type: "compact/completed", session_id: "w3-mock", data: { compact_id: "c1", status: "completed", tokens_before: 8000, tokens_after: 2000, summary: "Done" } } }));
    await page.waitForFunction(() => document.body.innerText.includes("Compacted conversation"), null, { timeout: scaleTimeout(5_000) });

    // #89 items 6 & 7: ApprovalCard avoids duplicate cwd + clarifies Allow session
    ws.send(JSON.stringify({
      jsonrpc: "2.0",
      id: 9901,
      method: "approval.request",
      params: { session_id: "w3-mock", kind: "tool", tool: "bash", cwd: "/repo", command: "ls", proposed_amendment: { argv: ["ls"], cwd: "/repo" } },
    }));
    await page.locator('[data-component="approval-card"]').waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
    const apText = await page.locator('[data-component="approval-card"]').innerText();
    assert((apText.match(/cwd:\s*\/repo/g) ?? []).length === 1, `#89: duplicated cwd in ApprovalCard: ${apText}`);
    assert(apText.includes("Allow matching requests in this session only"), `#89: unclear Allow session copy: ${apText}`);

    // #100.2: Rich mermaid tool renders inside [data-rich-tool="mermaid"] .mermaid-card with scrollWidth <= clientWidth at 390px
    await page.locator('#workbench-inspector .inspector-close-btn').click();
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
    assert(
      richMermaid390.count >= 1 &&
        richMermaid390.metrics.every((m) => m.clientWidth > 0 && m.scrollWidth <= m.clientWidth),
      `#100.2: [data-rich-tool="mermaid"] .mermaid-card overflowed at 390px: ${JSON.stringify(richMermaid390)}`,
    );
    await page.setViewportSize({ width: 1280, height: 860 });
    await page.waitForTimeout(100);
    if (await page.evaluate(() => document.querySelector("#sessions-sidebar")?.classList.contains("collapsed"))) {
      await page.getByRole("button", { name: "Toggle sessions sidebar" }).click();
      await page.waitForFunction(() => !document.querySelector("#sessions-sidebar")?.classList.contains("collapsed"), null, { timeout: scaleTimeout(3_000) });
    }

    // #91: SettingsView keeps sensitive && !redacted editable
    await page.locator("#sessions-sidebar button", { hasText: "Settings" }).click();
    await page.locator('input[aria-label="Option proxy.secret"]').waitFor({ state: "visible", timeout: scaleTimeout(5_000) });

    // #81: Disconnect with protocol 3.2 renders 3.1+ mare web url guidance
    ws.close();
    await page.locator(".auth-banner").first().waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
    const authText = await page.locator(".auth-banner").first().innerText();
    assert(authText.includes("mare web url") && !authText.includes("on 3.1+"), `#81: 3.2 treated as legacy instead of 3.1+: ${authText}`);

    console.log("[e2e:w3] Part B mocked Chromium checks passed!");
  } finally {
    await browser.close();
    server.stop(true);
  }
}

async function runSearchScrollRegressionSuite() {
  console.log("[e2e:w3] Part C: Running #67 Chromium search geometry (1440/1920) & scroll-freedom checks...");
  const distDir = resolve(import.meta.dir, "..", "plugins", "web-ui", "dist");
  const MIME: Record<string, string> = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".svg": "image/svg+xml",
    ".json": "application/json",
  };
  const fillerLines = Array.from({ length: 55 }, (_, i) => `- Detail paragraph ${i + 1}: ensuring tall row layout across wide viewports.`).join("\n");
  const twoTurnItems = [
    { item_id: "u1", type: "user_message", message: { role: "user", content: [{ type: "text", text: "Turn 1 user prompt" }] } },
    { item_id: "a1", type: "assistant_message", message: { role: "assistant", content: [{ type: "text", text: `Start with turn1TopNeedle right here.\n\n${fillerLines}` }] } },
    { item_id: "u2", type: "user_message", message: { role: "user", content: [{ type: "text", text: "Turn 2 user prompt" }] } },
    { item_id: "a2", type: "assistant_message", message: { role: "assistant", content: [{ type: "text", text: `${fillerLines}\n\nEnd with turn2BottomNeedle.` }] } },
  ];
  const longItems = [
    ...twoTurnItems,
    ...Array.from({ length: 8 }, (_, i) => ([
      { item_id: `u-extra-${i}`, type: "user_message", message: { role: "user", content: [{ type: "text", text: `Follow-up prompt ${i + 3}` }] } },
      { item_id: `a-extra-${i}`, type: "assistant_message", message: { role: "assistant", content: [{ type: "text", text: `Answer ${i + 3}:\n\n${fillerLines}` }] } },
    ])).flat(),
  ];
  let activeItems = twoTurnItems;

  const server = Bun.serve({
    port: 0,
    fetch(req, srv) {
      const u = new URL(req.url);
      if (u.pathname === "/rpc") {
        if (srv.upgrade(req)) return undefined;
        return new Response("upgrade failed", { status: 400 });
      }
      const rel = u.pathname === "/ui" || u.pathname === "/ui/" ? "index.html" : u.pathname.replace(/^\/ui\//, "");
      const filePath = resolve(distDir, rel);
      if (!filePath.startsWith(distDir) || !existsSync(filePath)) {
        return new Response("Not found", { status: 404 });
      }
      return new Response(readFileSync(filePath), {
        headers: { "content-type": MIME[extname(filePath)] ?? "application/octet-stream" },
      });
    },
    websocket: {
      message(ws, raw) {
        const msg = JSON.parse(String(raw));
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
          reply({ data: activeItems, next_cursor: null });
        } else if (msg.method === "subagent.list" || msg.method === "llm.list_models") {
          reply({ data: [] });
        } else if (msg.method === "llm.get_model") {
          reply({ model: null, effort: null });
        } else {
          reply({ data: [] });
        }
      },
    },
  });

  const browser = await chromium.launch({ headless: true });
  try {
    // 1. Short 2-turn conversation at 1440x900 and 1920x1080: first search must keep <mark> visible inside viewport
    activeItems = twoTurnItems;
    for (const vp of [{ width: 1440, height: 900 }, { width: 1920, height: 1080 }]) {
      const ctx = await browser.newContext({ viewport: vp });
      const page = await ctx.newPage();
      await page.goto(`http://127.0.0.1:${server.port}/ui/?rpc=ws://127.0.0.1:${server.port}/rpc`, { waitUntil: "domcontentloaded" });
      await waitForConnected(page);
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
          scrollTop: Math.round(scroller.scrollTop),
          scrollHeight: Math.round(scroller.scrollHeight),
          clientHeight: Math.round(scroller.clientHeight),
          srTop: Math.round(sr.top),
          srBottom: Math.round(sr.bottom),
          mrTop: Math.round(mr.top),
          mrBottom: Math.round(mr.bottom),
          visible: mr.top >= sr.top - 1 && mr.bottom <= sr.bottom + 1,
        };
      });
      assert(
        geom && geom.visible,
        `#67 (${vp.width}x${vp.height}): turn1TopNeedle not visible inside .timeline-scroll: ${JSON.stringify(geom)}`,
      );
      await ctx.close();
    }

    // 2. Long conversation at 1440x900: wheel scroll, 1st End key press, and 1st Jump-to-latest click must NOT fight user
    activeItems = longItems;
    const ctxLong = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const pageLong = await ctxLong.newPage();
    await pageLong.goto(`http://127.0.0.1:${server.port}/ui/?rpc=ws://127.0.0.1:${server.port}/rpc`, { waitUntil: "domcontentloaded" });
    await waitForConnected(pageLong);
    await pageLong.waitForFunction(() => document.body.innerText.includes("Follow-up prompt 10"), null, { timeout: scaleTimeout(5_000) });
    await pageLong.waitForTimeout(150);

    await pageLong.locator("textarea#composer-input").focus();
    await pageLong.keyboard.press("Control+f");
    const searchLong = pageLong.locator('input[aria-label="Search transcript"]');
    await searchLong.fill("turn1TopNeedle");
    await pageLong.waitForTimeout(450);

    const atMatchTop = await pageLong.evaluate(() => Math.round(document.querySelector(".timeline-scroll")!.scrollTop));
    const scrollerBox = await pageLong.locator(".timeline-scroll").boundingBox();
    assert(scrollerBox, "#67: missing .timeline-scroll boundingBox");
    await pageLong.mouse.move(scrollerBox!.x + scrollerBox!.width / 2, scrollerBox!.y + scrollerBox!.height / 2);
    await pageLong.mouse.wheel(0, 700);
    await pageLong.waitForTimeout(400);
    const afterWheel = await pageLong.evaluate(() => Math.round(document.querySelector(".timeline-scroll")!.scrollTop));
    assert(
      afterWheel >= atMatchTop + 200,
      `#67: mouse wheel scroll was blocked or snapped back (before=${atMatchTop}, after=${afterWheel})`,
    );

    // Trigger match navigation again, then press End ONCE on .timeline-scroll -> must reach bottom on 1st try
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
    assert(
      Math.abs(afterEnd.max - afterEnd.scrollTop) <= 8,
      `#67: End key did not reach bottom on first press: ${JSON.stringify(afterEnd)}`,
    );

    // Trigger match navigation again, then click Jump to latest ONCE -> must reach bottom on 1st click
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
    assert(
      Math.abs(afterJump.max - afterJump.scrollTop) <= 8,
      `#67: Jump to latest did not reach bottom on first click: ${JSON.stringify(afterJump)}`,
    );
    await ctxLong.close();

    console.log("[e2e:w3] Part C #67 search scroll checks passed!");
  } finally {
    await browser.close();
    server.stop(true);
  }
}

await runRealMareW3Suite();
await runMockedW3Suite();
await runSearchScrollRegressionSuite();
console.log("[e2e:w3] ALL 24 W3 issues verified live in Chromium!");
