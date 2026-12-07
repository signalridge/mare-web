import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright";
import { scaleTimeout, startMareWebHarness } from "./mare-harness";

const screenshotDir = process.env.SCREENSHOT_DIR;
if (screenshotDir) {
  mkdirSync(screenshotDir, { recursive: true });
}

const fauxScript = [
  {
    reasoning: "Inspecting the workspace and preparing a new file write that requires approval.",
    text: "Let me create `demo.txt` in the workspace.",
    tool_calls: [
      {
        name: "write",
        arguments: { path: "demo.txt", content: "hello from mare-web\nline 2\n" },
      },
    ],
  },
  {
    text: [
      "Done! Created `demo.txt` cleanly.",
      "",
      "```typescript",
      "export function greet(name: string): string {",
      "  return `hello ${name}`;",
      "}",
      "```",
    ].join("\n"),
  },
];

const pluginSurfaceScript = `return {
  name = "e2e-surface",
  inject = { "commands" },
  apply = function(ctx)
    ctx.commands:register("e2e-surface", {
      description = "Show E2E plugin surfaces",
      run = function()
        local ui = mare.ui
        if ui and ui.set_widget then
          ui.set_widget("e2e-widget", "above-editor", ui.Lines({
            ui.Row({
              ui.Span(" [INFO] "):hl("MareAccent"):bold(),
              ui.Span("\u{f15b} Workspace widget · 中文状态 · \u{e0a0} main"):hl("MareAccent"):bold(),
            }),
            ui.Checklist({
              { text = "Node renderer active", done = true },
              { text = "Live plugin surface", active = true },
            }),
          }), 10)
        end
        if ui and ui.set_status then
          ui.set_status("e2e-status", "right", ui.Span("\u{f15b} E2E"):hl("MareAccent"):bold(), 10, true)
        end
        if ui and ui.print then
          ui.print(ui.Block(ui.Lines({
            ui.Line({ ui.Span("renderer: "):hl("MareMuted"), ui.Span("@mare-web/node-renderer"):bold() }),
            ui.Line({ ui.Span("glyph: "):hl("MareMuted"), ui.Span("\u{e0a0} Nerd Font + 中文"):hl("MareSuccess") }),
          }), { title = "Plugin Notice", border_style = "MareBorder" }))
        end
        if ui and ui.overlay then
          ui.overlay("Plugin Surface Demo", ui.Lines({
            ui.Block(ui.Lines({
              ui.Line({ ui.Span("Widget: "):bold(), ui.Span("rendered"):hl("MareSuccess") }),
              ui.Line({ ui.Span("Print: "):bold(), ui.Span("rendered"):hl("MareSuccess") }),
              ui.Line({ ui.Span("Theme: "):bold(), ui.Span("dynamic CSS"):hl("MareAccent") }),
            }), { title = "Components", border_style = "MareBorder" }),
            ui.Line({ ui.Span("Esc"):bold(), ui.Span(" close overlay"):hl("MareMuted") }),
          }))
        end
      end,
    })
  end,
}
`;

const harness = await startMareWebHarness({
  fauxScript,
  preset: "read-only",
  extraPlugins: { "e2e-surface": pluginSurfaceScript },
});
const browser = await chromium.launch({ headless: true });

try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  page.on("pageerror", (err) => pageErrors.push(err.message));
  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
  });

  // 1. Open authenticated URL -> sets cookie & redirects cleanly without ?token=
  console.log("[e2e] 1. opening /ui/?token=...");
  await page.goto(`${harness.baseUrl}/ui/?token=${encodeURIComponent(harness.token)}`);
  await page.waitForSelector('[data-component="mare-app"]');
  await page.waitForFunction(
    () =>
      document.querySelector('[data-component="mare-app"]')?.getAttribute("data-connection-state") ===
        "connected" && document.body.innerText.includes("READ"),
    null,
    { timeout: scaleTimeout(10_000) },
  );
  if (page.url().includes("token=")) {
    throw new Error(`Expected token query parameter to be stripped after redirect, got ${page.url()}`);
  }

  // 2. Submit prompt -> triggers reasoning + write tool call -> ApprovalCard appears in read-only preset
  console.log("[e2e] 2. submitting prompt...");
  const textarea = page.locator("textarea.composer-textarea");
  await textarea.fill("Create demo.txt");
  await textarea.press("Enter");

  const approvalCard = page.locator('[data-component="approval-card"]');
  await approvalCard.waitFor({ state: "visible", timeout: scaleTimeout(10_000) });
  if (screenshotDir) {
    await page.screenshot({ path: join(screenshotDir, "01-approval-prompt.png") });
  }

  // 3. Approve once -> tool executes, turn completes with Shiki highlighted code block
  console.log("[e2e] 3. approving write tool...");
  await approvalCard.getByRole("button", { name: "Allow once" }).click();
  await page.locator('[data-component="code-block"]').waitFor({ state: "visible", timeout: scaleTimeout(10_000) });
  await page.waitForFunction(
    () =>
      document.body.innerText.includes("Done! Created") &&
      document.querySelector('[data-component="mare-app"]')?.getAttribute("data-busy") === "false",
    null,
    { timeout: scaleTimeout(10_000) },
  );
  // Verify context_disclosure (<system-reminder>) stays hidden and pluralization/TUI labels hold
  const bodyBeforeSwitch = await page.evaluate(() => document.body.innerText);
  if (bodyBeforeSwitch.includes("Available subagent models") || bodyBeforeSwitch.includes("<system-reminder>")) {
    throw new Error("Expected context_disclosure message to stay hidden from transcript");
  }
  if (bodyBeforeSwitch.includes("1 lines")) {
    throw new Error("Found ungrammatical '1 lines' in transcript");
  }

  // Expand the reasoning block and tool card to verify rendered details in screenshot
  await page.locator('[data-component="reasoning-block"] button').first().click();
  await page.locator('[data-component="tool-card"] button').first().click();
  await page.waitForTimeout(150);
  if (screenshotDir) {
    await page.screenshot({ path: join(screenshotDir, "02-chat-timeline.png") });
  }

  // 4. Slash command autocomplete + Model picker modal
  console.log("[e2e] 4. testing slash autocomplete & model picker...");
  await textarea.fill("/per");
  await page.locator(".slash-popup").waitFor({ state: "visible" });
  if (screenshotDir) {
    await page.screenshot({ path: join(screenshotDir, "03-slash-autocomplete.png") });
  }
  await textarea.fill("");

  await page.getByTitle("Select model and reasoning effort").click();
  await page.locator(".dialog-content").waitFor({ state: "visible" });
  await page.waitForTimeout(180);
  if (screenshotDir) {
    await page.screenshot({ path: join(screenshotDir, "04-model-picker.png") });
  }
  await page.getByRole("button", { name: "Close model picker" }).click();

  // 5. Create a new session in sidebar and switch back
  console.log("[e2e] 5. creating new session...");
  await page.getByRole("button", { name: "New thread", exact: true }).click();
  await page.waitForFunction(() => document.querySelectorAll(".session-item").length >= 2, null, {
    timeout: scaleTimeout(10_000),
  });
  await page.locator(".session-item:not(.active) button.session-item-select").first().click();
  await page.waitForFunction(() => document.body.innerText.includes("Done! Created"), null, {
    timeout: scaleTimeout(10_000),
  });
  const bodyAfterSwitch = await page.evaluate(() => document.body.innerText);
  if (bodyAfterSwitch.includes("Available subagent models") || bodyAfterSwitch.includes("<system-reminder>")) {
    throw new Error("Expected context_disclosure message to stay hidden after session switch replay");
  }

  // 6. Exercise live plugin surfaces: widget, status, ui/print, overlay, Nerd font & permissions.set
  console.log("[e2e] 6. verifying plugin widgets, status, print, overlay, Nerd Font & permissions.set...");
  await textarea.fill("/e2e-surface");
  await textarea.press("Enter");
  await page.locator('[data-component="widget-area-above-editor"]').waitFor({ state: "visible", timeout: scaleTimeout(10_000) });
  await page.waitForFunction(
    () =>
      document.body.innerText.includes("Workspace widget") &&
      document.body.innerText.includes("E2E"),
    null,
    { timeout: scaleTimeout(10_000) },
  );
  await page.locator('[data-component="overlay-surface"]').waitFor({ state: "visible", timeout: scaleTimeout(10_000) });
  const fontLoaded = await page.evaluate(async () => {
    await document.fonts.ready;
    return document.fonts.check('12px "Symbols Nerd Font Mono"');
  });
  if (!fontLoaded) {
    throw new Error('Expected bundled "Symbols Nerd Font Mono" font to load in Chromium');
  }
  await page.waitForTimeout(100);
  if (screenshotDir) {
    await page.screenshot({ path: join(screenshotDir, "06-plugin-surfaces.png") });
  }
  await page.keyboard.press("Escape");
  await page.locator('[data-component="overlay-surface"]').waitFor({ state: "hidden", timeout: scaleTimeout(5_000) });
  await page.locator(".timeline-scroll").evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await page.locator('[data-entry-kind="print"]').waitFor({ state: "visible", timeout: scaleTimeout(10_000) });

  // #37: Open /help overlay, close via X (ui.close_overlay), switch sessions & return, reload page -> stays closed
  console.log("[e2e] 6b. verifying /help overlay stays closed across session switch & reload (#37)...");
  await textarea.fill("/help");
  await textarea.press("Enter");
  await page.locator('[data-component="overlay-surface"]').waitFor({ state: "visible", timeout: scaleTimeout(10_000) });
  await page.locator('[data-component="overlay-surface"] button[aria-label="Close overlay"]').click();
  await page.locator('[data-component="overlay-surface"]').waitFor({ state: "hidden", timeout: scaleTimeout(5_000) });
  await page.getByRole("button", { name: "New thread", exact: true }).click();
  await page.waitForFunction(() => document.querySelectorAll(".session-item").length >= 2, null, {
    timeout: scaleTimeout(10_000),
  });
  await page.locator(".session-item:not(.active) button.session-item-select").first().click();
  await page.waitForFunction(() => document.body.innerText.includes("Done! Created"), null, {
    timeout: scaleTimeout(10_000),
  });
  await page.waitForTimeout(250);
  if ((await page.locator('[data-component="overlay-surface"]').count()) !== 0) {
    throw new Error("Expected dismissed /help overlay to remain closed after switching back to session");
  }
  await page.reload();
  await page.locator("textarea.composer-textarea").waitFor({ state: "visible", timeout: scaleTimeout(10_000) });
  await page.waitForTimeout(300);
  if ((await page.locator('[data-component="overlay-surface"]').count()) !== 0) {
    throw new Error("Expected dismissed /help overlay to remain closed across session switch and reload");
  }

  // #40 & #42: Typing /new switches to a fresh session and autofocuses composer
  await textarea.fill("/new");
  await textarea.press("Enter");
  await page.waitForFunction(
    () =>
      document.querySelectorAll(".session-item").length >= 2 &&
      !document.body.innerText.includes("Done! Created"),
    null,
    { timeout: scaleTimeout(10_000) },
  );
  await page.waitForFunction(
    () => document.activeElement?.classList?.contains("composer-textarea") === true,
    null,
    { timeout: scaleTimeout(5_000) },
  );

  await page.getByTitle("Switch permission preset").click();
  await page.locator(".dialog-content").waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
  await page.locator(".dialog-content button", { hasText: "AUTO · auto" }).click();
  await page.waitForFunction(
    () => document.querySelector('[data-component="statusbar"]')?.textContent?.includes("AUTO"),
    null,
    { timeout: scaleTimeout(10_000) },
  );

  // 7. Rotate token -> server closes WS with 4001 -> UI shows Login required & mare --web hint
  console.log("[e2e] 7. rotating token...");
  const rotateRes = Bun.spawnSync(
    [harness.mareBin, "token", "rotate", "--accept-partial", "fs_host_protect"],
    { cwd: harness.wsDir, env: harness.env, stdout: "pipe", stderr: "pipe" },
  );
  if (rotateRes.exitCode !== 0) {
    throw new Error(`mare token rotate failed: ${rotateRes.stderr.toString()}`);
  }
  // Trigger a live WS frame so the server's WS pump detects token rotation immediately instead of waiting for ping interval
  await page.getByRole("button", { name: "New thread", exact: true }).click();
  await page.waitForFunction(
    () =>
      document.body.innerText.includes("Login required") &&
      document.body.innerText.includes("?token="),
    null,
    { timeout: scaleTimeout(10_000) },
  );
  if (screenshotDir) {
    await page.screenshot({ path: join(screenshotDir, "05-auth-required.png") });
  }

  if (pageErrors.length > 0 || consoleErrors.length > 0) {
    throw new Error(`Browser errors: ${[...pageErrors, ...consoleErrors].join("; ")}`);
  }

  console.log("[e2e] Playwright browser E2E passed (auth, streaming, reasoning, tool card, approval, slash, model picker, session switch, 4001 token rotation)");
} finally {
  await browser.close();
  harness.cleanup();
}
