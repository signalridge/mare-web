import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import {
  attachBrowserErrorCollector,
  expect,
  scaleTimeout,
  test,
  waitForConnected,
  withMareHarness,
} from "./fixtures";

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
              ui.Span("\\u{f15b} Workspace widget · 中文状态 · \\u{e0a0} main"):hl("MareAccent"):bold(),
            }),
            ui.Checklist({
              { text = "Node renderer active", done = true },
              { text = "Live plugin surface", active = true },
            }),
          }), 10)
        end
        if ui and ui.set_status then
          ui.set_status("e2e-status", "right", ui.Span("\\u{f15b} E2E"):hl("MareAccent"):bold(), 10, true)
        end
        if ui and ui.print then
          ui.print(ui.Block(ui.Lines({
            ui.Line({ ui.Span("renderer: "):hl("MareMuted"), ui.Span("@mare-web/node-renderer"):bold() }),
            ui.Line({ ui.Span("glyph: "):hl("MareMuted"), ui.Span("\\u{e0a0} Nerd Font + 中文"):hl("MareSuccess") }),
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

test("core browser E2E (auth, streaming, approvals, slash, model picker, overlays, session switch, 4001 rotation)", async ({
  page,
}) => {
  const errors = attachBrowserErrorCollector(page);
  await withMareHarness(
    { fauxScript, preset: "read-only", extraPlugins: { "e2e-surface": pluginSurfaceScript } },
    async (harness) => {
      // 1. Open authenticated URL -> sets cookie & redirects cleanly without ?token=
      await page.goto(`${harness.baseUrl}/ui/?token=${encodeURIComponent(harness.token)}`);
      await waitForConnected(page);
      await expect(page.locator("body")).toContainText("READ");
      expect(page.url()).not.toContain("token=");

      // 2. Submit prompt -> triggers reasoning + write tool call -> ApprovalCard appears in read-only preset
      const textarea = page.locator("textarea.composer-textarea");
      await textarea.fill("Create demo.txt");
      await textarea.press("Enter");

      const approvalCard = page.locator('[data-component="approval-card"]');
      await expect(approvalCard).toBeVisible({ timeout: scaleTimeout(10_000) });
      if (screenshotDir) {
        await page.screenshot({ path: join(screenshotDir, "01-approval-prompt.png") });
      }

      // 3. Approve once -> tool executes, turn completes with Shiki highlighted code block
      await approvalCard.getByRole("button", { name: "Allow once" }).click();
      await expect(page.locator('[data-component="code-block"]')).toBeVisible({
        timeout: scaleTimeout(10_000),
      });
      await page.waitForFunction(
        () =>
          document.body.innerText.includes("Done! Created") &&
          document.querySelector('[data-component="mare-app"]')?.getAttribute("data-busy") === "false",
        null,
        { timeout: scaleTimeout(10_000) },
      );

      const bodyBeforeSwitch = await page.evaluate(() => document.body.innerText);
      expect(bodyBeforeSwitch).not.toContain("Available subagent models");
      expect(bodyBeforeSwitch).not.toContain("<system-reminder>");
      expect(bodyBeforeSwitch).not.toContain("1 lines");

      await page.locator('[data-component="reasoning-block"] button').first().click();
      await page.locator('[data-component="tool-card"] button').first().click();
      await page.waitForTimeout(150);
      if (screenshotDir) {
        await page.screenshot({ path: join(screenshotDir, "02-chat-timeline.png") });
      }

      // 4. Slash command autocomplete + Model picker modal
      await textarea.fill("/per");
      await expect(page.locator(".slash-popup")).toBeVisible();
      if (screenshotDir) {
        await page.screenshot({ path: join(screenshotDir, "03-slash-autocomplete.png") });
      }
      await textarea.fill("");

      await page.getByTitle("Select model and reasoning effort").click();
      await expect(page.locator(".dialog-content")).toBeVisible();
      await page.waitForTimeout(180);
      if (screenshotDir) {
        await page.screenshot({ path: join(screenshotDir, "04-model-picker.png") });
      }
      await page.getByRole("button", { name: "Close model picker" }).click();

      // 5. Create a new session in sidebar and switch back
      await page.getByRole("button", { name: "New thread", exact: true }).click();
      await page.waitForFunction(() => document.querySelectorAll(".session-item").length >= 2, null, {
        timeout: scaleTimeout(10_000),
      });
      await page.locator(".session-item:not(.active) button.session-item-select").first().click();
      await expect(page.locator("body")).toContainText("Done! Created", {
        timeout: scaleTimeout(10_000),
      });
      const bodyAfterSwitch = await page.evaluate(() => document.body.innerText);
      expect(bodyAfterSwitch).not.toContain("Available subagent models");
      expect(bodyAfterSwitch).not.toContain("<system-reminder>");

      // 6. Exercise live plugin surfaces: widget, status, ui/print, overlay, Nerd Font & permissions.set
      await textarea.fill("/e2e-surface");
      await textarea.press("Enter");
      await expect(page.locator('[data-component="widget-area-above-editor"]')).toBeVisible({
        timeout: scaleTimeout(10_000),
      });
      await expect(page.locator("body")).toContainText("Workspace widget");
      await expect(page.locator("body")).toContainText("E2E");
      await expect(page.locator('[data-component="overlay-surface"]')).toBeVisible({
        timeout: scaleTimeout(10_000),
      });
      const fontLoaded = await page.evaluate(async () => {
        await document.fonts.ready;
        return document.fonts.check('12px "Symbols Nerd Font Mono"');
      });
      expect(fontLoaded).toBe(true);
      await page.waitForTimeout(100);
      if (screenshotDir) {
        await page.screenshot({ path: join(screenshotDir, "06-plugin-surfaces.png") });
      }
      await page.keyboard.press("Escape");
      await expect(page.locator('[data-component="overlay-surface"]')).toBeHidden({
        timeout: scaleTimeout(5_000),
      });
      await page.locator(".timeline-scroll").evaluate((el) => {
        el.scrollTop = el.scrollHeight;
      });
      await expect(page.locator('[data-entry-kind="print"]')).toBeVisible({
        timeout: scaleTimeout(10_000),
      });

      // 6b. #37: Open /help overlay, close via X (ui.close_overlay), switch sessions & return, reload page -> stays closed
      await textarea.fill("/help");
      await textarea.press("Enter");
      await expect(page.locator('[data-component="overlay-surface"]')).toBeVisible({
        timeout: scaleTimeout(10_000),
      });
      await page.locator('[data-component="overlay-surface"] button[aria-label="Close overlay"]').click();
      await expect(page.locator('[data-component="overlay-surface"]')).toBeHidden({
        timeout: scaleTimeout(5_000),
      });
      await page.getByRole("button", { name: "New thread", exact: true }).click();
      await page.waitForFunction(() => document.querySelectorAll(".session-item").length >= 2, null, {
        timeout: scaleTimeout(10_000),
      });
      await page.locator(".session-item:not(.active) button.session-item-select").first().click();
      await expect(page.locator("body")).toContainText("Done! Created", {
        timeout: scaleTimeout(10_000),
      });
      await page.waitForTimeout(250);
      await expect(page.locator('[data-component="overlay-surface"]')).toHaveCount(0);
      await page.reload();
      await expect(page.locator("textarea.composer-textarea")).toBeVisible({
        timeout: scaleTimeout(10_000),
      });
      await page.waitForTimeout(300);
      await expect(page.locator('[data-component="overlay-surface"]')).toHaveCount(0);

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
      await expect(page.locator(".dialog-content")).toBeVisible({ timeout: scaleTimeout(5_000) });
      await page.locator(".dialog-content button", { hasText: "AUTO · auto" }).click();
      await expect(page.locator('[data-component="statusbar"]')).toContainText("AUTO", {
        timeout: scaleTimeout(10_000),
      });

      // 7. Rotate token -> server closes WS with 4001 -> UI shows Login required & mare --web hint
      const rotateRes = spawnSync(
        harness.mareBin,
        ["token", "rotate", "--accept-partial", "fs_host_protect"],
        { cwd: harness.wsDir, env: harness.env as NodeJS.ProcessEnv, encoding: "utf8" },
      );
      expect(rotateRes.status, `mare token rotate failed: ${rotateRes.stderr}`).toBe(0);

      await page.getByRole("button", { name: "New thread", exact: true }).click();
      await expect(page.locator("body")).toContainText("Login required", {
        timeout: scaleTimeout(10_000),
      });
      await expect(page.locator("body")).toContainText("?token=");
      if (screenshotDir) {
        await page.screenshot({ path: join(screenshotDir, "05-auth-required.png") });
      }

      errors.assertNone();
    },
  );
});
