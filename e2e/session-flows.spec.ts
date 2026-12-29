import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { WebSocket } from "ws";
import {
  attachBrowserErrorCollector,
  expect,
  inListOrder,
  scaleTimeout,
  startMockWebUiServer,
  test,
  waitForConnected,
  withMareHarness,
} from "./fixtures";

const w2PluginScript = `return {
  name = "w2-e2e-plugin",
  inject = { "commands" },
  apply = function(ctx)
    ctx.commands:register("w2-confirm", {
      description = "Open live confirm dialog",
      run = function()
        local res = mare.ui.confirm("W2 Confirm", "Proceed with W2 action?")
        if res then
          mare.ui.notify("w2-confirm-yes", "info")
        else
          mare.ui.notify("w2-confirm-no", "info")
        end
      end,
    })
    ctx.commands:register("w2-editor", {
      description = "Open live editor dialog",
      run = function()
        local txt = mare.ui.editor({ title = "W2 Editor", prefill = "initial text" })
        if txt then
          mare.ui.notify("w2-editor-saved:" .. txt, "info")
        else
          mare.ui.notify("w2-editor-cancelled", "info")
        end
      end,
    })
    ctx.commands:register("w2-select", {
      description = "Open live select dialog",
      run = function()
        local chosen = mare.ui.select("Plan review", {
          "Approve plan",
          "Revise plan",
          "Alternative step",
          "Fourth option",
        })
        if chosen then
          mare.ui.notify("w2-select:" .. tostring(chosen), "info")
        else
          mare.ui.notify("w2-select-cancelled", "info")
        end
      end,
    })
  end,
}
`;

const fauxScript = [
  { text: "Alpha turn 1 completed cleanly." },
  {
    reasoning: "Preparing a write tool call that triggers approval in read-only preset.",
    text: "Need approval to write file.",
    tool_calls: [{ name: "write", arguments: { path: "w2-approved.txt", content: "approved-w2\n" } }],
  },
  { text: "Command finished cleanly." },
  { text: "Literal XML check noted cleanly." },
  { text: "Mention check noted cleanly." },
  { text: "Forked child persisted turn." },
  { text: "Tab 2 follow-up after archive." },
  { text: "Fork1 level turn completed." },
  { text: "Fork2 deep turn completed." },
];

test.describe("session, composer, and dialog flow verification", () => {
  test("verifies live mare flows (shortcuts, mentions, drafts, attachments, forks, archive, dialogs)", async ({ browser }) => {
    await withMareHarness(
      {
        fauxScript,
        preset: "read-only",
        extraPlugins: { "w2-e2e": w2PluginScript },
      },
      async (harness) => {
        writeFileSync(join(harness.wsDir, "my space file.txt"), "Content inside file with spaces\n", "utf8");
        writeFileSync(join(harness.wsDir, "plain.txt"), "Plain attached file content\n", "utf8");

        const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
        const page = await context.newPage();
        const browserErrors = attachBrowserErrorCollector(page);

        try {
          await page.goto(`${harness.baseUrl}/ui/?token=${encodeURIComponent(harness.token)}`);
          await waitForConnected(page, { requireLiveSync: true });

          const textarea = page.locator("textarea.composer-textarea");
          await textarea.focus();

          await page.keyboard.press("?");
          expect(await textarea.inputValue()).toBe("?");
          expect(await page.locator('[data-component="command-palette"][role="dialog"]').count()).toBe(0);
          await textarea.fill("");

          await textarea.fill("/clone");
          await textarea.press("Enter");
          await page.waitForFunction(
            () => document.body.innerText.toLowerCase().includes("send a message first"),
            null,
            { timeout: scaleTimeout(8_000) },
          );

          await textarea.fill("/session");
          await textarea.press("Enter");
          await page.locator('[data-component="overlay-surface"]').waitFor({ state: "visible", timeout: scaleTimeout(8_000) });
          expect(
            await page.evaluate(() => !document.body.innerText.includes("Use the sidebar or Command Palette")),
          ).toBe(true);
          await page.keyboard.press("Escape");
          await page.locator('[data-component="overlay-surface"]').waitFor({ state: "hidden", timeout: scaleTimeout(5_000) });
          await textarea.focus();

          await textarea.fill("First alpha prompt for preview");
          await page.locator('button[aria-label="Send"]:not([disabled])').waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
          await textarea.press("Enter");
          await page.waitForFunction(
            () => document.body.innerText.includes("Alpha turn 1 completed cleanly."),
            null,
            { timeout: scaleTimeout(10_000) },
          );

          await textarea.fill("Check Send button focus");
          const sendBtn = page.locator('button[aria-label="Send"]');
          await sendBtn.click();
          await page.waitForFunction(
            () => document.body.innerText.includes("Command finished cleanly.") || document.body.innerText.includes("Need approval"),
            null,
            { timeout: scaleTimeout(10_000) },
          );
          const activeAfterSend = await page.evaluate(() => document.activeElement?.className ?? "");
          expect(activeAfterSend).toContain("composer-textarea");

          const approvalCard = page.locator('[data-component="approval-card"]');
          await approvalCard.waitFor({ state: "visible", timeout: scaleTimeout(10_000) });
          await page.getByRole("button", { name: "Settings" }).click();
          await page.locator(".mgmt-scroll-wrap").waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
          await page.locator(".mgmt-scroll-wrap button").first().focus();
          await page.keyboard.press("Escape");
          await page.locator(".mgmt-scroll-wrap").waitFor({ state: "hidden", timeout: scaleTimeout(5_000) });
          await expect(approvalCard).toBeVisible();

          await approvalCard.getByRole("button", { name: "Allow once" }).click();
          await page.waitForFunction(
            () => document.body.innerText.includes("Command finished cleanly."),
            null,
            { timeout: scaleTimeout(10_000) },
          );
          const activeAfterAllow = await page.evaluate(() => document.activeElement?.tagName ?? "NONE");
          expect(activeAfterAllow).not.toBe("BODY");

          const literalXml = 'Question:\n<file path="example.txt">\nkeep literal body\n</file>\nwhy?';
          await textarea.fill(literalXml);
          await sendBtn.click();
          await page.waitForFunction(
            () =>
              document.body.innerText.includes("Literal XML check noted cleanly.") &&
              document.querySelector('[data-component="mare-app"]')?.getAttribute("data-busy") !== "true",
            null,
            { timeout: scaleTimeout(10_000) },
          );
          const literalStillVisible = await page.evaluate(() => {
            const userMsgs = Array.from(document.querySelectorAll(".msg-user"));
            const last = userMsgs.at(-1);
            return Boolean(last && last.textContent?.includes("keep literal body"));
          });
          expect(literalStillVisible).toBe(true);

          await textarea.focus();
          await page.keyboard.type('Inspect @"my space');
          const spaceMention = page.locator('[data-component="mention-popup"] .slash-item', { hasText: "my space file.txt" });
          await spaceMention.waitFor({ state: "visible", timeout: scaleTimeout(8_000) });
          await page.waitForTimeout(200);
          await spaceMention.click();
          const afterMentionVal = await textarea.inputValue();
          expect(afterMentionVal).toContain('@"my space file.txt" ');
          await sendBtn.click();
          await page.waitForFunction(
            () => document.body.innerText.includes("Mention check noted cleanly."),
            null,
            { timeout: scaleTimeout(10_000) },
          );
          const mentionPillVisible = await page.evaluate(() => {
            const userMsgs = Array.from(document.querySelectorAll(".msg-user"));
            const last = userMsgs.at(-1);
            return Boolean(last && last.textContent?.includes("my space file.txt"));
          });
          expect(mentionPillVisible).toBe(true);

          const titleBtn = page.locator('button[title*="Click to rename"]');
          await titleBtn.click();
          const renameInput = page.locator('input[aria-label="Rename session"]');
          await renameInput.fill("Should Discard");
          await renameInput.press("Escape");
          await page.waitForTimeout(100);
          expect(await titleBtn.innerText()).not.toContain("Should Discard");
          await titleBtn.click();
          await renameInput.fill("W2 Primary Session");
          await renameInput.press("Enter");
          await page.waitForFunction(
            () => document.querySelector('button[title*="Click to rename"]')?.textContent?.includes("W2 Primary Session"),
            null,
            { timeout: scaleTimeout(8_000) },
          );

          const tab2 = await context.newPage();
          await tab2.goto(`${harness.baseUrl}/ui/?token=${encodeURIComponent(harness.token)}`);
          await waitForConnected(tab2, { requireLiveSync: true });
          await tab2.waitForFunction(
            () => document.body.innerText.includes("W2 Primary Session"),
            null,
            { timeout: scaleTimeout(8_000) },
          );
          await textarea.fill("/name Renamed From Tab1");
          await textarea.press("Enter");
          await tab2.waitForFunction(
            () => document.body.innerText.includes("Renamed From Tab1"),
            null,
            { timeout: scaleTimeout(8_000) },
          );
          await tab2.close();

          const fileInput = page.locator('input[type="file"]');
          const dupFile = { name: "plain.txt", mimeType: "text/plain", buffer: Buffer.from("Hello attachment bytes") };
          await fileInput.setInputFiles([dupFile]);
          await page.locator(".composer-attachment-chip").first().waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
          await fileInput.setInputFiles([dupFile]);
          await page.waitForTimeout(150);
          expect(await page.locator(".composer-attachment-chip").count()).toBe(1);
          await textarea.fill("Unsent draft in W2 Primary");
          await page.waitForTimeout(200);

          await page.getByRole("button", { name: "New thread" }).click();
          await page.waitForFunction(
            () => {
              const title = document.querySelector('button[title*="Click to rename"]')?.textContent ?? "";
              const app = document.querySelector('[data-component="mare-app"]');
              return !title.includes("Renamed From Tab1") && app?.getAttribute("data-sync-state") === "live";
            },
            null,
            { timeout: scaleTimeout(8_000) },
          );
          expect(await textarea.inputValue()).toBe("");
          expect(await page.locator(".composer-attachment-chip").count()).toBe(0);

          const primaryRow = page.locator(".session-item-select", { hasText: "Renamed From Tab1" }).first();
          await primaryRow.dblclick();
          await page.waitForFunction(
            () => document.querySelector<HTMLTextAreaElement>("textarea.composer-textarea")?.value === "Unsent draft in W2 Primary",
            null,
            { timeout: scaleTimeout(8_000) },
          );
          expect(await page.locator(".composer-attachment-chip").count()).toBe(1);

          await page.reload();
          await waitForConnected(page, { requireLiveSync: true });
          expect(await textarea.inputValue()).toBe("Unsent draft in W2 Primary");
          expect(await page.locator(".composer-attachment-chip").count()).toBe(1);

          await page.locator('.composer-attachment-chip button[aria-label^="Remove attachment"]').click();
          const activeAfterRmAttach = await page.evaluate(() => document.activeElement?.className ?? "");
          expect(activeAfterRmAttach).toContain("composer-textarea");

          await textarea.fill("");
          const bigBuf = Buffer.alloc(600 * 1024, "a");
          await fileInput.setInputFiles([{ name: "big-600k.log", mimeType: "text/plain", buffer: bigBuf }]);
          await page.locator(".composer-attachment-chip", { hasText: "big-600k.log" }).waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
          await page.reload();
          await waitForConnected(page, { requireLiveSync: true });
          expect(await page.locator(".composer-attachment-chip").count()).toBe(0);
          await expect(page.locator('button[aria-label="Send"]')).toBeDisabled();
          await page.waitForFunction(
            () => document.body.innerText.includes("big-600k.log"),
            null,
            { timeout: scaleTimeout(5_000) },
          );

          await textarea.fill("");
          await textarea.press("ArrowUp");
          const recalled = await textarea.inputValue();
          expect(recalled.length).toBeGreaterThan(0);
          await textarea.fill("");

          const forkTurnWrap = page.locator('.entry-turn-wrap:has(button[aria-label="Fork from here"])').first();
          await forkTurnWrap.hover();
          await forkTurnWrap.locator('button[aria-label="Fork from here"]').click();
          await page.waitForFunction(
            () => {
              const app = document.querySelector('[data-component="mare-app"]');
              const child = document.querySelector(".sidebar-tree-child.active");
              const ta = document.querySelector<HTMLTextAreaElement>("textarea.composer-textarea");
              return Boolean(
                child &&
                  app?.getAttribute("data-connection-state") === "connected" &&
                  app?.getAttribute("data-sync-state") === "live" &&
                  ta &&
                  !ta.disabled,
              );
            },
            null,
            { timeout: scaleTimeout(8_000) },
          );
          await expect(page.locator(".sidebar-tree-child.active").first()).toBeVisible();

          const beforeForkAsst = await page.locator(".msg-assistant").count();
          await textarea.fill("Persist forked child turn");
          await page.locator('button[aria-label="Send"]:not([disabled])').waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
          await textarea.press("Enter");
          await page.waitForFunction(
            (minAsst) =>
              document.body.innerText.includes("Persist forked child turn") &&
              document.querySelectorAll(".msg-assistant").length > minAsst &&
              document.querySelector('[data-component="mare-app"]')?.getAttribute("data-busy") === "false",
            beforeForkAsst,
            { timeout: scaleTimeout(10_000) },
          );
          await page.getByRole("button", { name: "New thread" }).click();
          await page.waitForFunction(
            () =>
              document.querySelector(".sidebar-tree-child.active") === null &&
              document.querySelector('[data-component="mare-app"]')?.getAttribute("data-sync-state") === "live",
            null,
            { timeout: scaleTimeout(8_000) },
          );
          await page.waitForTimeout(250);
          await page.reload();
          await waitForConnected(page, { requireLiveSync: true });
          const expandParentBtn = page.locator('button[aria-label^="Expand forked sessions for Renamed From Tab1"]').first();
          await expandParentBtn.waitFor({ state: "visible", timeout: scaleTimeout(8_000) });
          await expandParentBtn.click();
          const openForkBtn = page.locator('button[aria-label^="Open forked session "]').first();
          await openForkBtn.waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
          for (let attempt = 0; attempt < 5; attempt++) {
            await openForkBtn.click();
            try {
              await page.waitForFunction(
                () =>
                  document.body.innerText.includes("Persist forked child turn") &&
                  document.querySelector('[data-component="inspector-agent-detail"]') === null,
                null,
                { timeout: scaleTimeout(attempt === 4 ? 8_000 : 2_500) },
              );
              break;
            } catch (err) {
              const closingToast = await page.evaluate(() =>
                document.body.innerText.toLowerCase().includes("session is closing"),
              );
              if (!closingToast || attempt === 4) throw err;
              await page.waitForTimeout(400);
            }
          }

          const forkedUrl = page.url();
          const syncTab2 = await context.newPage();
          await syncTab2.goto(forkedUrl);
          await waitForConnected(syncTab2, { requireLiveSync: true });
          await syncTab2.waitForFunction(
            () => document.body.innerText.includes("Persist forked child turn"),
            null,
            { timeout: scaleTimeout(8_000) },
          );

          await textarea.fill("/archive");
          await page.locator('button[aria-label="Send"]:not([disabled])').waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
          await textarea.press("Enter");
          try {
            await page.waitForFunction(
              () => {
                const app = document.querySelector('[data-component="mare-app"]');
                const activeTitle = document.querySelector(".session-item.active")?.textContent ?? "";
                const hasChild = document.querySelectorAll(".sidebar-tree-child").length > 0;
                return (
                  !hasChild &&
                  activeTitle.includes("Renamed From Tab1") &&
                  app?.getAttribute("data-sync-state") === "live"
                );
              },
              null,
              { timeout: scaleTimeout(8_000) },
            );
          } catch {
            const diag = await page.evaluate(() => ({
              conn: document.querySelector('[data-component="mare-app"]')?.getAttribute("data-connection-state"),
              sync: document.querySelector('[data-component="mare-app"]')?.getAttribute("data-sync-state"),
              activeTitle: document.querySelector(".session-item.active")?.textContent,
              hasChild: document.querySelectorAll(".sidebar-tree-child").length,
              toasts: Array.from(document.querySelectorAll(".toast-item")).map((t) => t.textContent),
              val: document.querySelector<HTMLTextAreaElement>("textarea.composer-textarea")?.value,
            }));
            throw new Error(`Tab1 after /archive diag: ${JSON.stringify(diag)}`);
          }
          await syncTab2.waitForFunction(
            () => {
              const app = document.querySelector('[data-component="mare-app"]');
              const hasChild = document.querySelectorAll(".sidebar-tree-child").length > 0;
              const ta = document.querySelector<HTMLTextAreaElement>("textarea.composer-textarea");
              return (
                !hasChild &&
                !document.body.innerText.includes("Persist forked child turn") &&
                app?.getAttribute("data-connection-state") === "connected" &&
                app?.getAttribute("data-sync-state") === "live" &&
                Boolean(ta && !ta.disabled)
              );
            },
            null,
            { timeout: scaleTimeout(8_000) },
          );
          const beforeTab2Asst = await syncTab2.locator(".msg-assistant").count();
          const tab2Ta = syncTab2.locator("textarea.composer-textarea");
          await tab2Ta.fill("Follow-up after archive from Tab 2");
          await syncTab2.locator('button[aria-label="Send"]:not([disabled])').waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
          await tab2Ta.press("Enter");
          await syncTab2.waitForFunction(
            (minAsst) =>
              document.body.innerText.includes("Follow-up after archive from Tab 2") &&
              document.querySelectorAll(".msg-assistant").length > minAsst &&
              document.querySelector('[data-component="mare-app"]')?.getAttribute("data-busy") === "false" &&
              !document.body.innerText.includes("is not open in this process"),
            beforeTab2Asst,
            { timeout: scaleTimeout(10_000) },
          );
          await syncTab2.close();

          await page.waitForTimeout(100);
          const primarySessionRow = page.locator('.session-row:has-text("Renamed From Tab1")').first();
          await primarySessionRow.hover();
          await primarySessionRow.locator('button[aria-label^="Archive session"]').click();
          await page.waitForFunction(
            () => {
              const app = document.querySelector('[data-component="mare-app"]');
              const ta = document.querySelector<HTMLTextAreaElement>("textarea.composer-textarea");
              const rows = Array.from(document.querySelectorAll(".session-row"));
              return (
                rows.every((r) => !r.textContent?.includes("Renamed From Tab1")) &&
                app?.getAttribute("data-sync-state") === "live" &&
                Boolean(ta && !ta.disabled)
              );
            },
            null,
            { timeout: scaleTimeout(8_000) },
          );

          await page.getByRole("button", { name: "Archived sessions" }).click();
          await page.waitForFunction(
            () => document.body.innerText.includes("Renamed From Tab1"),
            null,
            { timeout: scaleTimeout(8_000) },
          );
          const archivedRow = page.locator('[data-archived-session-id]:has-text("Renamed From Tab1")').first();
          await archivedRow.hover();
          await archivedRow.locator('button[aria-label^="Unarchive session"]').click();
          await page.waitForFunction(
            () => {
              const ta = document.querySelector<HTMLTextAreaElement>("textarea.composer-textarea");
              return (
                Array.from(document.querySelectorAll(".session-row:not([data-archived-session-id])")).some((r) =>
                  r.textContent?.includes("Renamed From Tab1"),
                ) && Boolean(ta && !ta.disabled)
              );
            },
            null,
            { timeout: scaleTimeout(8_000) },
          );

          const restoredParentRow = page.locator('.session-row:has-text("Renamed From Tab1")').first();
          await restoredParentRow.locator("button.session-item-select").click();
          await page.waitForFunction(
            () =>
              document.querySelector(".session-item.active")?.textContent?.includes("Renamed From Tab1") &&
              document.querySelector('[data-component="mare-app"]')?.getAttribute("data-sync-state") === "live",
            null,
            { timeout: scaleTimeout(8_000) },
          );
          await textarea.fill("/clone");
          await page.locator('button[aria-label="Send"]:not([disabled])').waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
          await textarea.press("Enter");
          await page.waitForFunction(
            () =>
              Boolean(document.querySelector(".sidebar-tree-child.active")) &&
              document.querySelector('[data-component="mare-app"]')?.getAttribute("data-sync-state") === "live",
            null,
            { timeout: scaleTimeout(8_000) },
          );
          await textarea.fill("Persist Fork1 level turn");
          await page.locator('button[aria-label="Send"]:not([disabled])').waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
          await textarea.press("Enter");
          await page.waitForFunction(
            () => {
              const items = Array.from(document.querySelectorAll(".msg-user, .msg-assistant"));
              const last = items[items.length - 1];
              return (
                document.body.innerText.includes("Persist Fork1 level turn") &&
                Boolean(last?.classList.contains("msg-assistant")) &&
                document.querySelector('[data-component="mare-app"]')?.getAttribute("data-busy") === "false"
              );
            },
            null,
            { timeout: scaleTimeout(10_000) },
          );
          await textarea.fill("/clone");
          await page.locator('button[aria-label="Send"]:not([disabled])').waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
          await textarea.press("Enter");
          await page.waitForFunction(
            () =>
              document.querySelectorAll('.sidebar-tree-child[data-tree-depth="2"].active').length === 1 &&
              document.querySelector('[data-component="mare-app"]')?.getAttribute("data-sync-state") === "live",
            null,
            { timeout: scaleTimeout(8_000) },
          );
          await textarea.fill("Persist Fork2 deep turn");
          await page.locator('button[aria-label="Send"]:not([disabled])').waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
          await textarea.press("Enter");
          await page.waitForFunction(
            () => {
              const items = Array.from(document.querySelectorAll(".msg-user, .msg-assistant"));
              const last = items[items.length - 1];
              return (
                document.body.innerText.includes("Persist Fork2 deep turn") &&
                Boolean(last?.classList.contains("msg-assistant")) &&
                document.querySelector('[data-component="mare-app"]')?.getAttribute("data-busy") === "false"
              );
            },
            null,
            { timeout: scaleTimeout(10_000) },
          );

          await page.getByRole("button", { name: "New thread" }).click();
          await page.waitForFunction(
            () =>
              document.querySelector(".sidebar-tree-child.active") === null &&
              !document.body.innerText.includes("Persist Fork2 deep turn") &&
              document.querySelector('[data-component="mare-app"]')?.getAttribute("data-sync-state") === "live",
            null,
            { timeout: scaleTimeout(8_000) },
          );
          await textarea.fill("/archive");
          await page.locator('button[aria-label="Send"]:not([disabled])').waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
          await textarea.press("Enter");
          await page.waitForFunction(
            () => Array.from(document.querySelectorAll(".toast-item")).some((t) => t.textContent?.includes("Nothing saved to archive")),
            null,
            { timeout: scaleTimeout(8_000) },
          );
          await page.waitForTimeout(250);
          const stayedUnsaved = await page.evaluate(() => ({
            activeTitle: document.querySelector(".session-item.active")?.textContent ?? "",
            hasDeepTurn: document.body.innerText.includes("Persist Fork2 deep turn"),
            hasFork1Turn: document.body.innerText.includes("Persist Fork1 level turn"),
          }));
          expect(stayedUnsaved.activeTitle).not.toContain("Renamed From Tab1");
          expect(stayedUnsaved.hasDeepTurn).toBe(false);
          expect(stayedUnsaved.hasFork1Turn).toBe(false);

          await page.reload();
          await waitForConnected(page, { requireLiveSync: true });
          const expandAfterReload = page.locator('button[aria-label^="Expand forked sessions for Renamed From Tab1"]').first();
          await expandAfterReload.waitFor({ state: "visible", timeout: scaleTimeout(8_000) });
          await expandAfterReload.click();
          const deepChildBtn = page.locator('.sidebar-tree-child[data-tree-depth="2"]').first();
          await deepChildBtn.waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
          await deepChildBtn.click();
          await page.waitForFunction(
            () => document.body.innerText.includes("Persist Fork2 deep turn"),
            null,
            { timeout: scaleTimeout(8_000) },
          );

          const headerBtn = page.locator('[data-component="mare-app"] header button').first();
          await headerBtn.focus();
          await page.keyboard.press("Alt+x");
          const palette = page.locator('[data-component="command-palette"][role="dialog"]');
          await palette.waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
          await page.keyboard.press("Control+f");
          await page.keyboard.press("Control+i");
          expect(await page.locator('input[aria-label="Search transcript"]').count()).toBe(0);
          expect(await page.locator(".inspector-pane:not(.collapsed)").count()).toBe(0);
          await page.keyboard.press("Alt+x");
          await palette.waitFor({ state: "hidden", timeout: scaleTimeout(5_000) });
          await page.waitForTimeout(80);
          const altXFocusTag = await page.evaluate(() => document.activeElement?.tagName);
          expect(altXFocusTag).not.toBe("BODY");

          await textarea.focus();
          await page.keyboard.press("Control+k");
          await palette.waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
          await page.waitForTimeout(80);
          await page.mouse.click(10, 10);
          await palette.waitFor({ state: "hidden", timeout: scaleTimeout(5_000) });
          await page.waitForTimeout(80);
          expect(await page.evaluate(() => document.activeElement?.className ?? "")).toContain("composer-textarea");

          await page.locator('button[title="Switch permission preset"]').click();
          await page.locator('.dialog-content:not([data-closed]) button', { hasText: "AUTO · auto" }).click();
          await page.waitForTimeout(100);
          expect(await page.evaluate(() => document.activeElement?.tagName ?? "")).not.toBe("BODY");

          await textarea.focus();
          await page.keyboard.press("Control+f");
          await page.locator('input[aria-label="Search transcript"]').waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
          await page.locator('button[aria-label="Close transcript search"]').click();
          expect(await page.evaluate(() => document.activeElement?.className ?? "")).toContain("composer-textarea");

          await textarea.fill("/w2-confirm");
          await textarea.press("Enter");
          await page.locator(".dialog-content:not([data-closed])").waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
          await page.waitForTimeout(50);
          await page.keyboard.press("y");
          await page.waitForFunction(() => document.body.innerText.includes("w2-confirm-yes"), null, { timeout: scaleTimeout(5_000) });
          await page.locator(".dialog-content").waitFor({ state: "hidden", timeout: scaleTimeout(5_000) });

          await textarea.fill("/w2-editor");
          await textarea.press("Enter");
          const edTa = page.locator(".dialog-content:not([data-closed]) textarea");
          await edTa.waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
          await edTa.fill("edited live text");
          await edTa.press("Escape");
          await page.waitForFunction(() => document.body.innerText.includes("Discard"), null, { timeout: scaleTimeout(3_000) });
          await edTa.press("Control+Enter");
          await page.waitForFunction(
            () => document.body.innerText.includes("w2-editor-saved:edited live text"),
            null,
            { timeout: scaleTimeout(5_000) },
          );

          browserErrors.assertNone();
        } finally {
          await context.close();
        }
      },
    );
  });

  test("verifies mocked dialogs, select keyboard navigation, queue focus, and subagents", async ({ page }) => {
    const sockets = new Set<WebSocket>();
    const rpcLog: Array<{ method?: string }> = [];
    const rpcResponses = new Map<number, { result?: { index?: number; key?: string; selected_indices?: number[]; confirmed?: boolean; action?: string } }>();
    const planMd =
      "# Migration Plan\n\n- Step 1: Audit\n- Step 2: Migrate\n\n" +
      Array.from({ length: 30 }, (_, i) => `Line ${i}: detailed specification notes`).join("\n\n");

    const server = await startMockWebUiServer({
      onWsOpen: (ws) => sockets.add(ws),
      onWsClose: (ws) => sockets.delete(ws),
      onWsMessage: (ws, parsed) => {
        const msg = parsed as { id?: number; method?: string; params?: unknown };
        rpcLog.push(msg);
        if (!msg.method) {
          if (typeof msg.id === "number") rpcResponses.set(msg.id, parsed as typeof rpcResponses extends Map<number, infer V> ? V : never);
          return;
        }
        const reply = (result: unknown) => ws.send(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }));
        if (msg.method === "initialize") {
          reply({
            protocol_version: "3.1",
            server: { name: "mare", version: "1.3.0" },
            capabilities: {
              methods: ["session.list", "session.list_items", "subagent.list", "subagent.cancel", "subagent.steer", "ui.attach", "events.subscribe"],
              callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true },
            },
            session: { session_id: "w2-mock", session_epoch: "ep1", cwd: "/repo", loaded: true },
          });
        } else if (msg.method === "session.list") {
          reply({ data: [{ session_id: "w2-mock", cwd: "/repo", loaded: true }], next_cursor: null });
        } else if (msg.method === "events.subscribe") {
          reply({ mode: "live", session_epoch: "ep1", seq: 1 });
        } else if (msg.method === "session.list_items") {
          reply({
            data: inListOrder(msg, [
              { item_id: "u1", type: "user_message", message: { role: "user", content: [{ type: "text", text: "Spawn subagents" }] } },
              {
                item_id: "a1",
                type: "assistant_message",
                message: { role: "assistant", content: [{ type: "tool_call", id: "tc-sl", name: "subagent_list", arguments: {} }] },
              },
              {
                item_id: "tc-sl",
                type: "tool_call",
                tool_call_id: "tc-sl",
                name: "subagent_list",
                status: "completed",
                message: {
                  role: "tool_result",
                  tool_call_id: "tc-sl",
                  details: {
                    agents: [
                      { subagent_id: "sub-can", name: "Cancelled worker", status: "cancelled", error: "cancelled", started_at_ms: 1000, ended_at_ms: 2000 },
                      { subagent_id: "sub-run", name: "Running worker", status: "running", started_at_ms: 1000 },
                    ],
                  },
                },
              },
            ]),
            next_cursor: null,
          });
        } else if (msg.method === "subagent.list") {
          reply({
            data: [
              { subagent_id: "sub-can", name: "Cancelled worker", status: "cancelled", error: "cancelled", started_at_ms: 1000, ended_at_ms: 2000 },
              { subagent_id: "sub-run", name: "Running worker", status: "running", started_at_ms: 1000 },
            ],
          });
        } else if (msg.method === "ui.attach") {
          reply({ session_id: "w2-mock", session_epoch: "ep1", responder: true, takeover: [], snapshot: { widgets: [], statuses: [], overlays: [] } });
        } else {
          reply({});
        }
      },
    });

    await page.setViewportSize({ width: 1280, height: 860 });
    try {
      await page.goto(`${server.baseUrl}/ui/`);
      await waitForConnected(page, { requireLiveSync: true });
      await page.locator('[data-component="subagent-run-card"]').waitFor({ state: "visible", timeout: scaleTimeout(8_000) });
      const wsClient = Array.from(sockets)[0]!;

      expect(await page.locator('[data-component="subagent-run-card"]').innerText()).not.toContain("cancelled: cancelled");

      await page.locator('[data-component="subagent-run-card"] button:has-text("Steer")').click();
      const steerInput = page.locator('input[aria-label^="Steer prompt"]');
      await steerInput.waitFor({ state: "visible", timeout: scaleTimeout(3_000) });
      expect(await steerInput.evaluate((el) => document.activeElement === el)).toBe(true);
      await steerInput.press("Escape");
      await steerInput.waitFor({ state: "hidden", timeout: scaleTimeout(3_000) });

      await page.locator('[data-component="subagent-run-card"] button:has-text("Cancel")').click();
      const cancelDlg = page.locator('[data-component="cancel-subagent-dialog"][role="alertdialog"]');
      await cancelDlg.waitFor({ state: "visible", timeout: scaleTimeout(3_000) });
      expect(rpcLog.some((m) => m.method === "subagent.cancel")).toBe(false);
      await cancelDlg.getByRole("button", { name: "Cancel subagent" }).click();
      await cancelDlg.waitFor({ state: "hidden", timeout: scaleTimeout(3_000) });
      expect(rpcLog.some((m) => m.method === "subagent.cancel")).toBe(true);

      wsClient.send(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 9501,
          method: "ui.select",
          params: {
            title: "Plan review",
            body: [{ type: "span", text: planMd }],
            selected: 0,
            keys: [{ key: "w", label: "workspace" }],
            tabs: [
              {
                label: "Plan",
                items: [
                  { label: "Approve", preview: { type: "markdown", text: planMd } },
                  { label: "Revise", preview: { type: "markdown", text: planMd } },
                  { label: "Option Three" },
                  { label: "Option Four" },
                ],
              },
              { label: "Raw", items: [{ label: "Inspect Raw" }] },
            ],
          },
        }),
      );
      await page.locator(".dialog-content:not([data-closed])").waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
      const diag = await page.evaluate(() => ({
        scrollTop: document.querySelector<HTMLElement>(".dialog-body")?.scrollTop ?? -1,
        hasSelectBody: Boolean(document.querySelector(".select-body")),
        hasPreviewPane: Boolean(document.querySelector(".select-preview-pane")),
      }));
      expect(diag.scrollTop).toBe(0);
      expect(diag.hasSelectBody).toBe(false);
      expect(diag.hasPreviewPane).toBe(true);

      const opt4Box = await page.locator('[role="option"]', { hasText: "Option Four" }).boundingBox();
      expect(opt4Box).not.toBeNull();
      await page.mouse.move(opt4Box!.x + opt4Box!.width / 2, opt4Box!.y + opt4Box!.height / 2);
      await page.keyboard.press("ArrowDown");
      await page.waitForTimeout(80);
      const selAfterDown = await page.locator('[role="option"][aria-selected="true"]').innerText();
      expect(selAfterDown).toContain("Revise");

      const filterInput = page.locator(".dialog-content:not([data-closed]) input");
      await filterInput.fill("Four");
      await filterInput.press("Escape");
      expect(await filterInput.inputValue()).toBe("");
      await expect(page.locator(".dialog-content:not([data-closed])")).toBeVisible();
      await filterInput.press("End");
      expect(await page.locator('[role="option"][aria-selected="true"]').innerText()).toContain("Option Four");
      await filterInput.press("Home");
      expect(await page.locator('[role="option"][aria-selected="true"]').innerText()).toContain("Approve");
      await filterInput.press("]");
      expect(await page.locator('.dialog-content:not([data-closed]) [role="tab"][aria-selected="true"]').innerText()).toContain("Raw");
      await page.locator('.dialog-content:not([data-closed]) [role="option"]').first().focus();
      await page.keyboard.press("w");
      await page.locator(".dialog-content:not([data-closed])").waitFor({ state: "hidden", timeout: scaleTimeout(5_000) });

      wsClient.send(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 9511,
          method: "ui.select",
          params: {
            title: "Keys + Enter",
            keys: [
              { key: "w", label: "workspace" },
              { key: "ctrl+d", label: "delete" },
            ],
            items: [{ label: "First" }, { label: "Second" }, { label: "Third" }],
          },
        }),
      );
      await page.locator(".dialog-content:not([data-closed])").waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("ArrowDown");
      await page.waitForTimeout(40);
      expect(await page.evaluate(() => document.activeElement?.id)).toBe("select-opt-2");
      await page.keyboard.press("Enter");
      await page.locator(".dialog-content:not([data-closed])").waitFor({ state: "hidden", timeout: scaleTimeout(5_000) });
      expect(rpcResponses.get(9511)?.result?.index).toBe(2);

      wsClient.send(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 9512,
          method: "ui.select",
          params: {
            title: "No search",
            allow_search: false,
            items: [{ label: "Alpha" }, { label: "Beta" }, { label: "Gamma" }],
          },
        }),
      );
      await page.locator(".dialog-content:not([data-closed])").waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("ArrowDown");
      await page.waitForTimeout(40);
      await page.keyboard.press("Enter");
      await page.locator(".dialog-content:not([data-closed])").waitFor({ state: "hidden", timeout: scaleTimeout(5_000) });
      expect(rpcResponses.get(9512)?.result?.index).toBe(2);

      wsClient.send(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 9513,
          method: "ui.select",
          params: {
            title: "Filter Tab & Escape",
            keys: [{ key: "w", label: "workspace" }],
            items: [{ label: "First" }, { label: "Second" }, { label: "Third" }],
          },
        }),
      );
      await page.locator(".dialog-content:not([data-closed])").waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
      await page.keyboard.press("/");
      await page.keyboard.type("i");
      await page.keyboard.press("ArrowDown");
      await page.waitForTimeout(30);
      await page.keyboard.press("Tab");
      await page.waitForTimeout(30);
      const activeAfterTab = await page.evaluate(() => ({
        id: document.activeElement?.id,
        sel: document.querySelector('[role="option"][aria-selected="true"]')?.textContent,
      }));
      expect(activeAfterTab.id).toBe("select-opt-2");
      expect(activeAfterTab.sel).toContain("Third");
      await page.keyboard.press("/");
      await page.keyboard.press("Backspace");
      await page.keyboard.type("Sec");
      await page.keyboard.press("Escape");
      await page.waitForTimeout(30);
      await page.keyboard.press("w");
      await page.locator(".dialog-content:not([data-closed])").waitFor({ state: "hidden", timeout: scaleTimeout(5_000) });
      expect(rpcResponses.get(9513)?.result?.index).toBe(1);
      expect(rpcResponses.get(9513)?.result?.key).toBe("w");

      wsClient.send(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 9514,
          method: "ui.select",
          params: {
            title: "Multi Ctrl+Space",
            multi: true,
            items: [{ label: "Item 1" }, { label: "Item 2" }, { label: "Item 3" }],
          },
        }),
      );
      await page.locator(".dialog-content:not([data-closed])").waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
      await page.keyboard.type("Item 2");
      await page.keyboard.press("Control+ ");
      await page.keyboard.press("Enter");
      await page.locator(".dialog-content:not([data-closed])").waitFor({ state: "hidden", timeout: scaleTimeout(5_000) });
      expect(rpcResponses.get(9514)?.result?.selected_indices).toEqual([1]);

      wsClient.send(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 9515,
          method: "ui.select",
          params: {
            select_id: "sel-upd-1",
            title: "Updatable focus select",
            keys: [{ key: "w", label: "workspace" }],
            items: [
              { id: "a", label: "First" },
              { id: "b", label: "Second" },
            ],
          },
        }),
      );
      await page.locator(".dialog-content:not([data-closed])").waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
      await page.keyboard.press("ArrowDown");
      await page.waitForTimeout(30);
      expect(await page.evaluate(() => document.activeElement?.id)).toBe("select-opt-1");
      wsClient.send(
        JSON.stringify({
          jsonrpc: "2.0",
          method: "ui.select.update",
          params: {
            select_id: "sel-upd-1",
            items: [
              { id: "z", label: "Zero" },
              { id: "a", label: "First" },
              { id: "b", label: "Second" },
            ],
          },
        }),
      );
      await page.waitForFunction(() => document.activeElement?.id === "select-opt-2", null, { timeout: scaleTimeout(3_000) });
      await page.keyboard.press("w");
      await page.locator(".dialog-content:not([data-closed])").waitFor({ state: "hidden", timeout: scaleTimeout(5_000) });
      expect(rpcResponses.get(9515)?.result?.index).toBe(2);
      expect(rpcResponses.get(9515)?.result?.key).toBe("w");

      wsClient.send(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 9516,
          method: "ui.select",
          params: {
            title: "Empty tab focus",
            tabs: [
              { label: "NonEmpty", items: [{ label: "Alpha" }] },
              { label: "EmptyTab", items: [] },
            ],
          },
        }),
      );
      await page.locator(".dialog-content:not([data-closed])").waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
      await page.keyboard.press("Tab");
      await page.waitForTimeout(30);
      expect(await page.evaluate(() => document.activeElement?.id)).toBe("select-opt-0");
      await page.keyboard.press("]");
      await page.waitForFunction(() => document.activeElement?.id === "select-options-list", null, { timeout: scaleTimeout(3_000) });
      await page.keyboard.press("]");
      await page.waitForFunction(() => document.activeElement?.id === "select-opt-0", null, { timeout: scaleTimeout(3_000) });
      await page.keyboard.press("Escape");
      await page.locator(".dialog-content:not([data-closed])").waitFor({ state: "hidden", timeout: scaleTimeout(5_000) });

      wsClient.send(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 9521,
          method: "ui.select",
          params: { title: "Queued Select", allow_search: false, items: [{ label: "One" }] },
        }),
      );
      wsClient.send(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 9522,
          method: "ui.confirm",
          params: { prompt: "Queued Confirm?" },
        }),
      );
      wsClient.send(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 9523,
          method: "mcp.elicitation",
          params: {
            server: "mock-mcp",
            message: "Queued Elicitation",
            requested_schema: { type: "object", properties: { secret: { type: "string", title: "Secret" } } },
          },
        }),
      );
      await page.locator(".dialog-content:not([data-closed])").waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
      await page.keyboard.press("Enter");
      await page.waitForFunction(
        () => document.querySelector(".dialog-content:not([data-closed])")?.textContent?.includes("Queued Confirm?"),
        null,
        { timeout: scaleTimeout(5_000) },
      );
      await page.waitForFunction(
        () => Boolean(document.activeElement && document.activeElement !== document.body && document.activeElement.closest(".dialog-content:not([data-closed])")),
        null,
        { timeout: scaleTimeout(3_000) },
      );
      await page.keyboard.press("y");
      await page.waitForFunction(
        () => document.querySelector(".dialog-content:not([data-closed])")?.textContent?.includes("Queued Elicitation"),
        null,
        { timeout: scaleTimeout(5_000) },
      );
      expect(rpcResponses.get(9522)?.result?.confirmed).toBe(true);
      await page.waitForFunction(
        () => Boolean(document.activeElement && document.activeElement !== document.body && document.activeElement.closest(".dialog-content:not([data-closed])")),
        null,
        { timeout: scaleTimeout(3_000) },
      );
      await page.keyboard.press("Escape");
      await page.locator(".dialog-content:not([data-closed])").waitFor({ state: "hidden", timeout: scaleTimeout(5_000) });
      expect(rpcResponses.get(9523)?.result?.action).toBe("cancel");

      wsClient.send(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 9502,
          method: "ui.questions",
          params: {
            title: "Required questions",
            questions: [
              {
                id: "q1",
                header: "Choice",
                question: "Pick required option",
                multi_select: true,
                allow_skip: false,
                options: [{ label: "Alpha" }, { label: "Beta" }],
              },
            ],
          },
        }),
      );
      await page.locator(".dialog-content:not([data-closed])").waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
      const focusedText = await page.evaluate(() => document.activeElement?.textContent ?? "");
      expect(focusedText).not.toContain("Skip");
      await page.getByRole("button", { name: "Submit" }).click();
      await page.locator('[data-component="questions-error"][role="alert"]').waitFor({ state: "visible", timeout: scaleTimeout(3_000) });
      await page.keyboard.press("Escape");
      await page.locator(".dialog-content:not([data-closed])").waitFor({ state: "hidden", timeout: scaleTimeout(5_000) });

      wsClient.send(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 9503,
          method: "approval.request",
          params: { session_id: "w2-mock", tool: "bash", summary: "Run echo", args: { command: "echo test" } },
        }),
      );
      const apCard = page.locator('[data-component="approval-card"]');
      await apCard.waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
      const denyReason = apCard.locator('input[aria-label="Optional reason for denial"]');
      await denyReason.fill("Blocked in E2E");
      await denyReason.press("Enter");
      await apCard.waitFor({ state: "hidden", timeout: scaleTimeout(5_000) });
    } finally {
      await server.close();
    }
  });
});
