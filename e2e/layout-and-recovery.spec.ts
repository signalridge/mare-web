import type { Page } from "@playwright/test";
import {
  attachBrowserErrorCollector,
  expect,
  scaleTimeout,
  test,
  withMareHarness,
  waitForConnected,
} from "./fixtures";

function makeLargeLines(count: number, prefix = "line"): string {
  return (
    Array.from({ length: count }, (_, idx) => `${prefix} ${String(idx + 1).padStart(4, "0")}: const v${idx + 1} = ${idx + 1};`).join("\n") +
    "\n"
  );
}

function make155KbMarkdown(): string {
  const chunks: string[] = [
    "# Massive Verification Document",
    "",
    "```ts",
    "export const check = (n: number) => n * 2;",
    "```",
    "",
  ];
  let totalLen = chunks.join("\n").length;
  let section = 0;
  while (totalLen < 155 * 1024) {
    section += 1;
    const block = [
      `## Section ${section} — Performance & Memory Validation`,
      "",
      `Paragraph ${section} exercises **bold text**, *italic text*, \`inline_code_${section}\`, and [a safe link](https://example.com/${section}) without exploding Solid signal graphs.`,
      "",
      `- Bullet ${section}.1 with **strong emphasis** and details`,
      `- Bullet ${section}.2 with \`code_${section}\` and metrics`,
      "",
    ].join("\n");
    chunks.push(block);
    totalLen += block.length + 1;
  }
  return chunks.join("\n");
}

function makeDeeplyNestedMarkdown(): string {
  const bidiPara = "Safe prefix \u202eevil_reversed_part\nNormal second line **bold tail**";
  const quoteLines = [
    "> ".repeat(30) + "Level-30 nested quote line with unbroken_token_abcdefghijklmnopqrstuvwxyz_0123456789",
  ].join("\n");
  const listLines = Array.from(
    { length: 25 },
    (_, i) => `${"  ".repeat(i)}- Deep level ${i + 1} item_token_abcdefghij`,
  ).join("\n");
  return [
    bidiPara,
    "",
    quoteLines,
    "",
    listLines,
    "",
    "- Nested Mermaid item:",
    "",
    "  ```mermaid",
    "  graph TD; A-->B;",
    "  ```",
  ].join("\n");
}

const large2000Content = makeLargeLines(2000);
const bidiScriptContent = makeLargeLines(2000, "# echo bidi");
const huge650KbWriteContent = makeLargeLines(16500);

const harnessAScript = [
  {
    reasoning: "Preparing 2,000-line write to bidi-tricked filename.",
    text: "Requesting approval to write the 2,000-line script.",
    tool_calls: [
      {
        name: "write",
        arguments: { path: "notes/report\u202efdp.sh", content: bidiScriptContent },
      },
    ],
  },
  {
    text: "Wrote bidi script cleanly.",
  },
  {
    text: "Listing workspace notes directory.",
    tool_calls: [
      {
        name: "bash",
        arguments: { command: "printf 'notes/report\\xe2\\x80\\xaefdp.sh ok\\n'" },
      },
    ],
  },
  {
    text: "Listed notes cleanly.",
  },
];

const harnessBScript = [{ text: make155KbMarkdown() }];

const harnessCScript = [
  { text: makeDeeplyNestedMarkdown() },
  {
    text: "Step 1: writing 2,000 lines to `large-2000.txt`.",
    tool_calls: [{ name: "write", arguments: { path: "large-2000.txt", content: large2000Content } }],
  },
  {
    text: "Step 2: reading `large-2000.txt`.",
    tool_calls: [{ name: "read", arguments: { path: "large-2000.txt", offset: 1, limit: 2000 } }],
  },
  {
    text: "Step 3: editing `large-2000.txt`.",
    tool_calls: [
      {
        name: "edit",
        arguments: {
          path: "large-2000.txt",
          old_string: "line 0001: const v1 = 1;\nline 0002: const v2 = 2;\n",
          new_string: "line 0001: const v1 = 101;\nline 0002: const v2 = 202;\n",
        },
      },
    ],
  },
  {
    text: "Step 4: running `seq 1 2000` in bash.",
    tool_calls: [{ name: "bash", arguments: { command: "seq 1 2000" } }],
  },
  { text: "All 4 2000-line tools finished." },
];

const harnessDScript = [
  {
    text: "Running `seq 1 150000` and writing a file before producing a >512 KiB item for reload recovery test.",
    tool_calls: [
      { name: "bash", arguments: { command: "seq 1 150000" } },
      { name: "write", arguments: { path: "large-2000.txt", content: large2000Content } },
    ],
  },
  // Place the >512 KiB payload on the final stop turn so faux/echo (100k context window)
  // finishes cleanly instead of failing step 2 with silent context overflow, while still
  // exceeding baseline.read's 512 KiB single-item budget on reload.
  {
    reasoning: huge650KbWriteContent,
    text: "Massive output completed.",
  },
];

async function openConnectedApp(page: Page, baseUrl: string, token: string) {
  await page.goto(`${baseUrl}/ui/?token=${encodeURIComponent(token)}`);
  await page.waitForSelector('[data-component="mare-app"]');
  await page.waitForFunction(
    () =>
      document.querySelector('[data-component="mare-app"]')?.getAttribute("data-connection-state") ===
        "connected" &&
      document.querySelector('[data-component="readonly-banner"]') === null,
    null,
    { timeout: scaleTimeout(10_000) },
  );
}

async function switchToAutoPreset(page: Page) {
  await page.getByTitle("Switch permission preset").click();
  await page.locator(".dialog-content").waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
  await page.locator(".dialog-content button", { hasText: "AUTO · auto" }).click();
  await page.waitForFunction(
    () => document.querySelector('[data-component="statusbar"]')?.textContent?.includes("AUTO"),
    null,
    { timeout: scaleTimeout(10_000) },
  );
}

test.describe("layout, markdown, and recovery regression verification", () => {
  test("verifies permissions, layering, bidi, geometry, mobile drawer", async ({ browser }) => {
    await withMareHarness({ fauxScript: harnessAScript, preset: "read-only" }, async (harness) => {
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const page = await context.newPage();
      const browserErrors = attachBrowserErrorCollector(page);

      try {
        await openConnectedApp(page, harness.baseUrl, harness.token);

        const permTrigger = page.getByTitle("Switch permission preset");
        await permTrigger.click();
        await page.locator(".dialog-content button", { hasText: "full-access" }).click();
        const denyConfirmBtn = page.getByRole("button", { name: "No", exact: true });
        await denyConfirmBtn.waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
        await denyConfirmBtn.click();
        await page.waitForTimeout(220);

        const afterDeclineNo = await page.evaluate(() => ({
          dialogCount: document.querySelectorAll(".dialog-content:not([data-closed])").length,
          bodyText: document.body.innerText,
          activeTag: document.activeElement?.tagName ?? null,
        }));
        expect(afterDeclineNo.dialogCount).toBe(0);
        expect(afterDeclineNo.bodyText.toLowerCase()).not.toContain("cancelled");
        expect(afterDeclineNo.bodyText).not.toContain("Failed to set permission");
        expect(afterDeclineNo.activeTag).not.toBeNull();
        expect(afterDeclineNo.activeTag).not.toBe("BODY");

        await permTrigger.click();
        await page.locator(".dialog-content button", { hasText: "full-access" }).click();
        await denyConfirmBtn.waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
        await page.keyboard.press("Escape");
        await page.waitForTimeout(220);

        const afterDeclineEsc = await page.evaluate(() => ({
          dialogCount: document.querySelectorAll(".dialog-content:not([data-closed])").length,
          bodyText: document.body.innerText,
          activeTag: document.activeElement?.tagName ?? null,
        }));
        expect(afterDeclineEsc.dialogCount).toBe(0);
        expect(afterDeclineEsc.bodyText.toLowerCase()).not.toContain("cancelled");
        expect(afterDeclineEsc.activeTag).not.toBeNull();
        expect(afterDeclineEsc.activeTag).not.toBe("BODY");

        await page.getByRole("button", { name: "Open command palette" }).click();
        const paletteInput = page.locator('[data-component="command-palette"] input');
        await paletteInput.waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
        await page.keyboard.press("Escape");
        await paletteInput.waitFor({ state: "hidden", timeout: scaleTimeout(5_000) });

        const textarea = page.locator("textarea.composer-textarea");
        await textarea.fill("Write 2000-line bidi file");
        await textarea.press("Enter");
        await textarea.click();
        await textarea.type("draft ");

        const approvalCard = page.locator('[data-component="approval-card"]');
        await approvalCard.waitFor({ state: "visible", timeout: scaleTimeout(10_000) });

        const activeIsComposer = await page.evaluate(
          () => document.activeElement?.classList.contains("composer-textarea") === true,
        );
        expect(activeIsComposer).toBe(true);
        await textarea.type("kept");
        expect(await textarea.inputValue()).toBe("draft kept");
        await textarea.fill("");

        await page.getByRole("button", { name: "Open command palette" }).click();
        await paletteInput.waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
        const paletteFocusAndLayer = await page.evaluate(() => {
          const input = document.querySelector('[data-component="command-palette"] input') as HTMLElement | null;
          const dialog = document.querySelector('[data-component="command-palette"]') as HTMLElement | null;
          const approvalLayer = document.querySelector(".approval-dock-layer") as HTMLElement | null;
          const dRect = dialog?.getBoundingClientRect();
          const hitEl = dRect ? document.elementFromPoint(dRect.left + dRect.width / 2, dRect.top + 32) : null;
          return {
            activeIsPalette: document.activeElement === input,
            hitInsideDialog: Boolean(dialog && hitEl && dialog.contains(hitEl)),
            paletteZ: dialog?.closest(".dialog-positioner")
              ? getComputedStyle(dialog.closest(".dialog-positioner")!).zIndex
              : "",
            approvalZ: approvalLayer ? getComputedStyle(approvalLayer).zIndex : "",
          };
        });
        expect(paletteFocusAndLayer.activeIsPalette).toBe(true);
        expect(paletteFocusAndLayer.hitInsideDialog).toBe(true);

        await paletteInput.fill("help");
        await paletteInput.press("Enter");
        await page.locator('[data-component="overlay-surface"]').waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
        await expect(approvalCard).toBeVisible();
        await page.locator('[data-component="overlay-surface"] button[aria-label="Close overlay"]').click();
        await page.locator('[data-component="overlay-surface"]').waitFor({ state: "hidden", timeout: scaleTimeout(5_000) });

        const approvalBidi = await page.evaluate(() => {
          const card = document.querySelector('[data-component="approval-card"]');
          const text = card?.textContent ?? "";
          const diffHeader = Array.from(card?.querySelectorAll(".diff-header bdi") ?? [])
            .map((el) => el.textContent ?? "")
            .join("");
          const bdis = Array.from(card?.querySelectorAll("bdi") ?? []).map((el) => ({
            text: el.textContent ?? "",
            bidi: getComputedStyle(el).unicodeBidi,
          }));
          return { text, diffHeader, bdis };
        });
        expect(approvalBidi.text).not.toContain("\u202e");
        expect(approvalBidi.diffHeader).toContain("notes/reportfdp.sh");
        expect(approvalBidi.bdis.some((b) => b.text.includes("reportfdp.sh") && b.bidi === "isolate")).toBe(true);

        await permTrigger.click();
        await page.locator(".dialog-content button", { hasText: "full-access" }).click();
        const confirmYes = page.getByRole("button", { name: "Yes", exact: true });
        await confirmYes.waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
        const confirmLayerCheck = await page.evaluate(() => {
          const dlg = document.querySelector(".dialog-content") as HTMLElement | null;
          const yesBtn = Array.from(dlg?.querySelectorAll("button") ?? []).find(
            (b) => b.textContent?.trim() === "Yes",
          ) as HTMLElement | undefined;
          const noBtn = Array.from(dlg?.querySelectorAll("button") ?? []).find(
            (b) => b.textContent?.trim() === "No",
          ) as HTMLElement | undefined;
          const hitYes = yesBtn
            ? (() => {
                const r = yesBtn.getBoundingClientRect();
                const h = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
                return h === yesBtn || yesBtn.contains(h);
              })()
            : false;
          const hitNo = noBtn
            ? (() => {
                const r = noBtn.getBoundingClientRect();
                const h = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
                return h === noBtn || noBtn.contains(h);
              })()
            : false;
          return {
            dialogLayer: dlg?.getAttribute("data-dialog-layer") ?? "",
            dockLayerCount: document.querySelectorAll(".approval-dock-layer").length,
            hitYes,
            hitNo,
          };
        });
        expect(confirmLayerCheck.dialogLayer).toBe("top");
        expect(confirmLayerCheck.dockLayerCount).toBe(0);
        expect(confirmLayerCheck.hitYes && confirmLayerCheck.hitNo).toBe(true);
        await page.getByRole("button", { name: "No", exact: true }).click();
        await page.waitForTimeout(200);
        await expect(approvalCard).toBeVisible();

        const assertApprovalLayout = async (label: string) => {
          const metrics = await page.evaluate(() => {
            const dock = document.querySelector(".approval-dock") as HTMLElement | null;
            const diffLines = document.querySelector(".approval-dock .diff-lines") as HTMLElement | null;
            const reasonInput = document.querySelector('input[aria-label="Optional reason for denial"]') as HTMLElement | null;
            const actions = document.querySelector(".approval-actions") as HTMLElement | null;
            const composer = document.querySelector(".composer-area") as HTMLElement | null;
            const denyBtn = Array.from(document.querySelectorAll(".approval-actions button")).find((b) =>
              b.textContent?.includes("Deny"),
            ) as HTMLElement | null;
            if (!dock || !diffLines || !reasonInput || !actions || !composer || !denyBtn) {
              return null;
            }
            const dockRect = dock.getBoundingClientRect();
            const diffRect = diffLines.getBoundingClientRect();
            const reasonRect = reasonInput.getBoundingClientRect();
            const actionsRect = actions.getBoundingClientRect();
            const composerRect = composer.getBoundingClientRect();
            const denyRect = denyBtn.getBoundingClientRect();
            const hitReason = document.elementFromPoint(reasonRect.left + reasonRect.width / 2, reasonRect.top + reasonRect.height / 2);
            const hitDeny = document.elementFromPoint(denyRect.left + denyRect.width / 2, denyRect.top + denyRect.height / 2);
            return {
              diffHeight: diffRect.height,
              dockTop: dockRect.top,
              dockBottom: dockRect.bottom,
              reasonTop: reasonRect.top,
              reasonBottom: reasonRect.bottom,
              reasonHeight: reasonRect.height,
              actionsTop: actionsRect.top,
              composerTop: composerRect.top,
              reasonClickable: hitReason === reasonInput,
              denyClickable: hitDeny === denyBtn || denyBtn.contains(hitDeny),
            };
          });
          expect(metrics, `(${label}): approval layout metrics`).not.toBeNull();
          expect(metrics!.diffHeight).toBeGreaterThanOrEqual(120);
          expect(metrics!.reasonHeight).toBeGreaterThanOrEqual(24);
          expect(metrics!.reasonBottom).toBeLessThanOrEqual(metrics!.actionsTop + 2);
          expect(metrics!.reasonBottom).toBeLessThanOrEqual(metrics!.composerTop + 2);
          expect(metrics!.reasonTop).toBeGreaterThanOrEqual(metrics!.dockTop - 1);
          expect(metrics!.reasonBottom).toBeLessThanOrEqual(metrics!.dockBottom + 1);
          expect(metrics!.reasonClickable).toBe(true);
          expect(metrics!.denyClickable).toBe(true);
        };

        await assertApprovalLayout("1440x900");
        await page.setViewportSize({ width: 390, height: 844 });
        await page.waitForTimeout(100);
        await assertApprovalLayout("390x844");

        await page.locator('button[aria-controls="sessions-sidebar"]').click();
        await page.locator('[data-component="sidebar-backdrop"]').waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
        await page.waitForTimeout(120);

        const navChecks = await page.evaluate(() => {
          const approvalLayer = document.querySelector(".approval-dock-layer") as HTMLElement | null;
          const sidebar = document.querySelector("#sessions-sidebar") as HTMLElement | null;
          const targets = ["Plugins", "MCP Servers", "Settings"].map((label) => {
            const btn = Array.from(sidebar?.querySelectorAll("button") ?? []).find((b) =>
              b.textContent?.includes(label),
            ) as HTMLElement | undefined;
            if (!btn) return { label, found: false, hitOk: false };
            const r = btn.getBoundingClientRect();
            const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
            return {
              label,
              found: true,
              hitOk: hit === btn || btn.contains(hit),
            };
          });
          return {
            behindClass: approvalLayer?.classList.contains("behind-drawer") ?? false,
            layerInert: Boolean(approvalLayer && (approvalLayer.inert || approvalLayer.hasAttribute("inert"))),
            targets,
          };
        });
        expect(navChecks.behindClass).toBe(true);
        expect(navChecks.layerInert).toBe(true);
        for (const t of navChecks.targets) {
          expect(t.found && t.hitOk, `sidebar nav "${t.label}" uncovered`).toBe(true);
        }

        await page.locator("#sessions-sidebar button", { hasText: "Settings" }).focus();
        await page.keyboard.press("Tab");
        const activeInsideApproval = await page.evaluate(() =>
          Boolean(document.activeElement?.closest(".approval-dock-layer, [data-component='approval-card']")),
        );
        expect(activeInsideApproval).toBe(false);
        await page.keyboard.press("Escape");
        await page.locator('[data-component="sidebar-backdrop"]').waitFor({ state: "hidden", timeout: scaleTimeout(5_000) });
        await expect(approvalCard).toBeVisible();

        await page.locator('button[aria-controls="sessions-sidebar"]').click();
        await page.locator('[data-component="sidebar-backdrop"]').waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
        await page.locator("#sessions-sidebar button", { hasText: "Settings" }).click();
        await page.locator('[data-component="settings-view"]').waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
        const hasElevatedMgmtPad = await page.evaluate(() =>
          Boolean(document.querySelector(".mgmt-scroll-wrap")?.classList.contains("with-elevated-approval")),
        );
        expect(hasElevatedMgmtPad).toBe(true);
        await page.getByRole("button", { name: "Back to thread" }).click();
        await page.locator('[data-component="settings-view"]').waitFor({ state: "hidden", timeout: scaleTimeout(5_000) });
        if (await page.locator('[data-component="sidebar-backdrop"]').isVisible().catch(() => false)) {
          await page.locator('[data-component="sidebar-backdrop"]').click({ position: { x: 350, y: 400 } });
          await page.locator('[data-component="sidebar-backdrop"]').waitFor({ state: "hidden", timeout: scaleTimeout(5_000) });
        }
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.waitForTimeout(100);

        const markReviewedBtn = approvalCard.getByRole("button", { name: "Mark reviewed" });
        if (await markReviewedBtn.isVisible().catch(() => false)) {
          await markReviewedBtn.click();
        }
        await approvalCard.getByRole("button", { name: "Allow once" }).click();
        await page.waitForFunction(
          () =>
            document.body.innerText.includes("Wrote bidi script cleanly.") &&
            document.querySelector('[data-component="mare-app"]')?.getAttribute("data-busy") === "false",
          null,
          { timeout: scaleTimeout(10_000) },
        );

        await page.locator('[data-component="tool-card"] button.collapsible-trigger').first().click();
        await page.locator(".file-card .file-path-chip").waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
        const postWriteBidi = await page.evaluate(() => {
          const toolCard = document.querySelector('[data-component="tool-card"]');
          const titleBdi = toolCard?.querySelector(".collapsible-title bdi");
          const chipBdi = toolCard?.querySelector(".file-path-chip bdi");
          const turnChips = Array.from(document.querySelectorAll(".turn-file-chip"));
          const changePaths = Array.from(document.querySelectorAll(".inspector-pane .change-path"));
          const leaks: string[] = [];
          const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
          while (walker.nextNode()) {
            const node = walker.currentNode;
            if (node.nodeValue && node.nodeValue.includes("\u202e")) {
              const parent = node.parentElement;
              leaks.push(`${parent?.tagName}.${parent?.className}: ${JSON.stringify(node.nodeValue.slice(0, 120))}`);
            }
          }
          return {
            leaks,
            titleText: toolCard?.querySelector(".collapsible-title")?.textContent ?? "",
            titleBdiExists: titleBdi !== null,
            chipText: chipBdi?.textContent ?? "",
            chipBidi: chipBdi ? getComputedStyle(chipBdi).unicodeBidi : "",
            turnChipsCount: turnChips.length,
            turnChipBdiExists: turnChips.every((el) => el.querySelector("bdi") !== null),
            changePathsCount: changePaths.length,
            changePathBdiExists: changePaths.every((el) => el.querySelector("bdi") !== null),
          };
        });
        expect(postWriteBidi.leaks).toEqual([]);
        expect(postWriteBidi.titleBdiExists).toBe(true);
        expect(postWriteBidi.titleText).toContain("reportfdp.sh");
        expect(postWriteBidi.chipBidi).toBe("isolate");
        expect(postWriteBidi.chipText).toContain("reportfdp.sh");
        if (postWriteBidi.turnChipsCount > 0) {
          expect(postWriteBidi.turnChipBdiExists).toBe(true);
        }
        if (postWriteBidi.changePathsCount > 0) {
          expect(postWriteBidi.changePathBdiExists).toBe(true);
        }

        await textarea.click();
        await textarea.type("@rep");
        const mentionPopup = page.locator('[data-component="mention-popup"]');
        await mentionPopup.waitFor({ state: "visible", timeout: scaleTimeout(8_000) });
        const mentionCheck = await page.evaluate(() => {
          const pop = document.querySelector('[data-component="mention-popup"]');
          const bdi = pop?.querySelector(".slash-name bdi");
          return {
            text: pop?.textContent ?? "",
            bdiText: bdi?.textContent ?? "",
            bdiStyle: bdi ? getComputedStyle(bdi).unicodeBidi : "",
          };
        });
        expect(mentionCheck.text).not.toContain("\u202e");
        expect(mentionCheck.bdiText).toContain("reportfdp.sh");
        expect(mentionCheck.bdiStyle).toBe("isolate");
        await textarea.fill("");

        await switchToAutoPreset(page);
        await textarea.fill("List notes with bidi");
        await textarea.press("Enter");
        await page.waitForFunction(
          () =>
            document.body.innerText.includes("Listed notes cleanly.") &&
            document.querySelector('[data-component="mare-app"]')?.getAttribute("data-busy") === "false",
          null,
          { timeout: scaleTimeout(10_000) },
        );
        const bashCard = page.locator('[data-component="tool-card"]').nth(1);
        const bashTrigger = bashCard.locator("button.collapsible-trigger");
        if ((await bashTrigger.getAttribute("aria-expanded")) !== "true") {
          await bashTrigger.click();
        }
        await bashCard.locator(".rich-terminal-out").waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
        const termBidi = await bashCard.evaluate((el) => {
          const pre = el.querySelector(".rich-terminal-out");
          const bdi = pre?.querySelector("bdi");
          const unisolatedLeaks: string[] = [];
          if (pre) {
            const walker = document.createTreeWalker(pre, NodeFilter.SHOW_TEXT);
            while (walker.nextNode()) {
              const n = walker.currentNode;
              if (n.nodeValue?.includes("\u202e") && !n.parentElement?.closest("bdi")) {
                unisolatedLeaks.push(n.nodeValue);
              }
            }
          }
          return {
            hasBdi: bdi !== null,
            bdiStyle: bdi ? getComputedStyle(bdi).unicodeBidi : "",
            bdiText: bdi?.textContent ?? "",
            unisolatedLeaks,
          };
        });
        expect(termBidi.hasBdi).toBe(true);
        expect(termBidi.bdiStyle).toBe("isolate");
        expect(termBidi.bdiText).toContain("\u202c");
        expect(termBidi.unisolatedLeaks).toEqual([]);

        browserErrors.assertNone();
      } finally {
        await context.close();
      }
    });
  });

  test("verifies 155 KB Markdown post-GC JS heap stays bounded", async ({ browser }) => {
    await withMareHarness({ fauxScript: harnessBScript, preset: "auto" }, async (harness) => {
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const page = await context.newPage();
      const browserErrors = attachBrowserErrorCollector(page);

      try {
        await openConnectedApp(page, harness.baseUrl, harness.token);

        const cdp = await context.newCDPSession(page);
        await cdp.send("HeapProfiler.enable");
        await cdp.send("HeapProfiler.collectGarbage");

        const textarea = page.locator("textarea.composer-textarea");
        await textarea.fill("Render 155KB markdown");
        await textarea.press("Enter");
        await page.waitForFunction(
          () =>
            document.querySelector('[data-component="mare-app"]')?.getAttribute("data-busy") === "false" &&
            Array.from(document.querySelectorAll(".md-root")).some((el) => (el.textContent?.length ?? 0) > 100_000),
          null,
          { timeout: scaleTimeout(20_000) },
        );

        await cdp.send("HeapProfiler.collectGarbage");
        const heapAfterStream = (await cdp.send("Runtime.getHeapUsage")) as { usedSize: number; totalSize: number };
        const afterStreamMb = heapAfterStream.usedSize / (1024 * 1024);
        expect(afterStreamMb).toBeLessThan(100);

        await page.reload();
        await page.waitForSelector('[data-component="mare-app"]');
        await page.waitForFunction(
          () =>
            document.querySelector('[data-component="mare-app"]')?.getAttribute("data-connection-state") === "connected" &&
            Array.from(document.querySelectorAll(".md-root")).some((el) => (el.textContent?.length ?? 0) > 100_000),
          null,
          { timeout: scaleTimeout(15_000) },
        );
        await cdp.send("HeapProfiler.collectGarbage");
        const heapAfterReload = (await cdp.send("Runtime.getHeapUsage")) as { usedSize: number; totalSize: number };
        const afterReloadMb = heapAfterReload.usedSize / (1024 * 1024);
        expect(afterReloadMb).toBeLessThan(100);

        browserErrors.assertNone();
      } finally {
        await context.close();
      }
    });
  });

  test("verifies Markdown bidi, 30-level quote / 25-level list, 2,000-line ToolCard height caps", async ({ browser }) => {
    await withMareHarness({ fauxScript: harnessCScript, preset: "auto" }, async (harness) => {
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const page = await context.newPage();
      const browserErrors = attachBrowserErrorCollector(page);

      try {
        await openConnectedApp(page, harness.baseUrl, harness.token);
        await switchToAutoPreset(page);

        const freshTextarea = page.locator("textarea.composer-textarea");
        await freshTextarea.fill("Render unterminated U+202E and deep nesting");
        await freshTextarea.press("Enter");
        await page.waitForFunction(
          () =>
            document.body.innerText.includes("Deep level 25") &&
            document.querySelector('[data-component="mare-app"]')?.getAttribute("data-busy") === "false",
          null,
          { timeout: scaleTimeout(10_000) },
        );

        const mdBidiCheck = await page.evaluate(() => {
          const mdRoot = Array.from(document.querySelectorAll(".md-root")).at(-1) ?? null;
          const p = mdRoot?.querySelector("p");
          const bdi = p?.querySelector("bdi");
          const outerQuote = mdRoot?.querySelector("blockquote");
          let qDepth = 0;
          let curQ: Element | null | undefined = outerQuote;
          while (curQ) {
            qDepth += 1;
            curQ = curQ.querySelector(":scope > blockquote");
          }
          const outerUl = mdRoot?.querySelector("ul");
          let ulDepth = 0;
          let curUl: Element | null | undefined = outerUl;
          while (curUl) {
            ulDepth += 1;
            curUl = curUl.querySelector(":scope > li > ul");
          }
          return {
            bdiText: bdi?.textContent ?? "",
            bdiComputed: bdi ? getComputedStyle(bdi).unicodeBidi : "",
            pHtml: p?.innerHTML ?? "",
            qDepth,
            ulDepth,
          };
        });
        expect(mdBidiCheck.bdiComputed).toBe("isolate");
        expect(mdBidiCheck.bdiText).toContain("\u202c");
        expect(mdBidiCheck.bdiText).not.toContain("Normal second line");
        expect(mdBidiCheck.pHtml).toContain("Normal second line");
        expect(mdBidiCheck.qDepth).toBeGreaterThanOrEqual(30);
        expect(mdBidiCheck.ulDepth).toBeGreaterThanOrEqual(25);

        await page.locator(".md-root li svg").first().waitFor({ state: "visible", timeout: scaleTimeout(10_000) });

        await page.setViewportSize({ width: 390, height: 844 });
        await page.waitForTimeout(100);
        const overflowMetrics = await page.evaluate(() => {
          const scroller = document.querySelector(".timeline-scroll") as HTMLElement | null;
          return {
            timelineScrollWidth: scroller?.scrollWidth ?? 0,
            timelineClientWidth: scroller?.clientWidth ?? 0,
            docScrollWidth: document.documentElement.scrollWidth,
            innerWidth: window.innerWidth,
          };
        });
        expect(overflowMetrics.timelineScrollWidth).toBeLessThanOrEqual(overflowMetrics.timelineClientWidth);
        expect(overflowMetrics.docScrollWidth).toBeLessThanOrEqual(overflowMetrics.innerWidth);
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.waitForTimeout(100);

        await freshTextarea.fill("Execute 2000-line Write, Read, Edit, Bash");
        await freshTextarea.press("Enter");
        await page.waitForFunction(
          () =>
            document.body.innerText.includes("All 4 2000-line tools finished.") &&
            document.querySelector('[data-component="mare-app"]')?.getAttribute("data-busy") === "false",
          null,
          { timeout: scaleTimeout(15_000) },
        );

        const cardCount = await page.locator('[data-component="tool-card"]').count();
        expect(cardCount).toBe(4);
        for (let i = 0; i < cardCount; i++) {
          const trigger = page.locator('[data-component="tool-card"]').nth(i).locator("button.collapsible-trigger");
          if ((await trigger.getAttribute("aria-expanded")) !== "true") {
            await trigger.click();
          }
        }
        await page.waitForTimeout(150);

        const toolHeights = await page.evaluate(() => {
          return Array.from(document.querySelectorAll('[data-component="tool-card"]')).map((card) => {
            const title = card.querySelector(".collapsible-title")?.textContent ?? "";
            const pre = card.querySelector(".file-card .code-block pre") as HTMLElement | null;
            return {
              title,
              cardHeight: card.getBoundingClientRect().height,
              preClientHeight: pre?.clientHeight ?? null,
              preScrollHeight: pre?.scrollHeight ?? null,
            };
          });
        });
        const writeCard = toolHeights.find((t) => t.title.startsWith("Write("));
        const readCard = toolHeights.find((t) => t.title.startsWith("Read("));
        expect(writeCard).toBeDefined();
        expect(readCard).toBeDefined();
        expect(writeCard!.cardHeight).toBeLessThan(700);
        expect(readCard!.cardHeight).toBeLessThan(700);
        expect(writeCard!.preClientHeight).not.toBeNull();
        expect(writeCard!.preClientHeight!).toBeLessThanOrEqual(365);
        expect(writeCard!.preScrollHeight ?? 0).toBeGreaterThan(5000);
        expect(readCard!.preClientHeight).not.toBeNull();
        expect(readCard!.preClientHeight!).toBeLessThanOrEqual(365);
        expect(readCard!.preScrollHeight ?? 0).toBeGreaterThan(5000);

        browserErrors.assertNone();
      } finally {
        await context.close();
      }
    });
  });

  test("verifies seq 1 150000 reload recovery", async ({ browser }) => {
    await withMareHarness({ fauxScript: harnessDScript, preset: "auto" }, async (harness) => {
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const page = await context.newPage();
      const browserErrors = attachBrowserErrorCollector(page);

      try {
        const wsFrames: Array<{ dir: "in" | "out"; payload: string }> = [];
        page.on("websocket", (ws) => {
          ws.on("framereceived", (frame) => {
            if (typeof frame.payload === "string") wsFrames.push({ dir: "in", payload: frame.payload });
          });
          ws.on("framesent", (frame) => {
            if (typeof frame.payload === "string") wsFrames.push({ dir: "out", payload: frame.payload });
          });
        });

        await openConnectedApp(page, harness.baseUrl, harness.token);
        await switchToAutoPreset(page);

        const freshTextarea = page.locator("textarea.composer-textarea");
        await freshTextarea.fill("Run huge seq 1 150000");
        await freshTextarea.press("Enter");
        await page.waitForFunction(
          () =>
            document.body.innerText.includes("Massive output completed.") &&
            document.querySelector('[data-component="mare-app"]')?.getAttribute("data-busy") === "false",
          null,
          { timeout: scaleTimeout(15_000) },
        );

        wsFrames.length = 0;
        await page.reload();
        await page.waitForSelector('[data-component="mare-app"]');
        await page.waitForFunction(
          () =>
            document.querySelector('[data-component="mare-app"]')?.getAttribute("data-connection-state") === "connected" &&
            (document.body.innerText.includes("Massive output completed.") ||
              document.body.innerText.includes("Run huge seq 1 150000")),
          null,
          { timeout: scaleTimeout(15_000) },
        );
        await waitForConnected(page, { requireLiveSync: true });
        await page.waitForTimeout(250);

        const reloadState = await page.evaluate(() => ({
          bodyText: document.body.innerText,
          toolCount: document.querySelectorAll('[data-component="tool-card"]').length,
        }));
        const sent = wsFrames.filter((f) => f.dir === "out").map((f) => f.payload);
        expect(sent.some((p) => p.includes('"session.list_items"'))).toBe(true);
        // The huge output is in the journal entries, which the newest-window read leaves out.
        expect(sent.some((p) => p.includes('"baseline.read"') && p.includes('"entries"'))).toBe(false);
        expect(reloadState.bodyText).not.toContain("What are we building?");
        expect(reloadState.bodyText).not.toContain("Sync error");
        expect(reloadState.bodyText).toContain("Run huge seq 1 150000");
        expect(reloadState.toolCount).toBeGreaterThanOrEqual(2);

        browserErrors.assertNone();
      } finally {
        await context.close();
      }
    });
  });
});
