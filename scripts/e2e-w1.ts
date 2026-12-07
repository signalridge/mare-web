import { chromium } from "playwright";
import { scaleTimeout, startMareWebHarness } from "./mare-harness";

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) {
    throw new Error(`Assertion failed: ${msg}`);
  }
}

function makeLargeLines(count: number, prefix = "line"): string {
  return Array.from({ length: count }, (_, idx) => `${prefix} ${String(idx + 1).padStart(4, "0")}: const v${idx + 1} = ${idx + 1};`).join("\n") + "\n";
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
  const listLines = Array.from({ length: 25 }, (_, i) => `${"  ".repeat(i)}- Deep level ${i + 1} item_token_abcdefghij`).join("\n");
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

const harnessBScript = [
  // #69: ~155 KB Markdown message
  {
    text: make155KbMarkdown(),
  },
];

const harnessCScript = [
  // #90 + #96: unterminated U+202E + 30-level blockquote + 25-level list
  {
    text: makeDeeplyNestedMarkdown(),
  },
  // #97: 2,000-line Write, Read, Edit, Bash in sequence
  {
    text: "Step 1: writing 2,000 lines to `large-2000.txt`.",
    tool_calls: [
      {
        name: "write",
        arguments: { path: "large-2000.txt", content: large2000Content },
      },
    ],
  },
  {
    text: "Step 2: reading `large-2000.txt`.",
    tool_calls: [
      {
        name: "read",
        arguments: { path: "large-2000.txt", offset: 1, limit: 2000 },
      },
    ],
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
    tool_calls: [
      {
        name: "bash",
        arguments: { command: "seq 1 2000" },
      },
    ],
  },
  {
    text: "All 4 2000-line tools finished.",
  },
];

const huge650KbWriteContent = makeLargeLines(16500);

const harnessDScript = [
  // #48: huge bash output + >512 KB tool_call item that triggers real baseline.item_too_large on reload
  {
    text: "Running `seq 1 150000` and writing a >600 KB item for reload recovery test.",
    tool_calls: [
      {
        name: "bash",
        arguments: { command: "seq 1 150000" },
      },
      {
        name: "write",
        arguments: { path: "oversize-650k.txt", content: huge650KbWriteContent },
      },
    ],
  },
  {
    text: "Massive output completed.",
  },
];

function attachErrorListeners(
  page: import("playwright").Page,
  pageErrors: string[],
  consoleErrors: string[],
) {
  page.on("pageerror", (err) => pageErrors.push(err.message));
  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
  });
}

async function openConnectedApp(
  page: import("playwright").Page,
  baseUrl: string,
  token: string,
) {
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

async function switchToAutoPreset(page: import("playwright").Page) {
  await page.getByTitle("Switch permission preset").click();
  await page.locator(".dialog-content").waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
  await page.locator(".dialog-content button", { hasText: "AUTO · auto" }).click();
  await page.waitForFunction(
    () => document.querySelector('[data-component="statusbar"]')?.textContent?.includes("AUTO"),
    null,
    { timeout: scaleTimeout(10_000) },
  );
}

async function verifyHarnessA(browser: import("playwright").Browser, pageErrors: string[], consoleErrors: string[]) {
  const harness = await startMareWebHarness({ fauxScript: harnessAScript, preset: "read-only" });
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    attachErrorListeners(page, pageErrors, consoleErrors);
    await openConnectedApp(page, harness.baseUrl, harness.token);

    // ------------------------------------------------------------------
    // #54: Declining full-access confirmation closes picker, restores focus, no cancelled toast, Esc intact
    // ------------------------------------------------------------------
    console.log("[e2e:w1] Testing #54 (full-access decline via No + Escape)...");
    const permTrigger = page.getByTitle("Switch permission preset");
    await permTrigger.click();
    await page.locator(".dialog-content button", { hasText: "full-access" }).click();
    const denyConfirmBtn = page.getByRole("button", { name: "No", exact: true });
    await denyConfirmBtn.waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
    await denyConfirmBtn.click();
    await page.waitForTimeout(220);

    const afterDeclineNo = await page.evaluate(() => {
      const dialogCount = document.querySelectorAll('.dialog-content:not([data-closed])').length;
      const bodyText = document.body.innerText;
      const activeTag = document.activeElement?.tagName ?? null;
      return { dialogCount, bodyText, activeTag };
    });
    assert(afterDeclineNo.dialogCount === 0, `Expected permission & confirmation dialogs closed, got ${afterDeclineNo.dialogCount}`);
    assert(!afterDeclineNo.bodyText.toLowerCase().includes("cancelled"), "Did not expect 'cancelled' error toast");
    assert(!afterDeclineNo.bodyText.includes("Failed to set permission"), "Did not expect 'Failed to set permission' toast");
    assert(afterDeclineNo.activeTag !== "BODY" && afterDeclineNo.activeTag !== null, `Expected focus restored off BODY, got ${afterDeclineNo.activeTag}`);

    // Retry via Escape
    await permTrigger.click();
    await page.locator(".dialog-content button", { hasText: "full-access" }).click();
    await denyConfirmBtn.waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
    await page.keyboard.press("Escape");
    await page.waitForTimeout(220);

    const afterDeclineEsc = await page.evaluate(() => {
      const dialogCount = document.querySelectorAll('.dialog-content:not([data-closed])').length;
      const bodyText = document.body.innerText;
      const activeTag = document.activeElement?.tagName ?? null;
      return { dialogCount, bodyText, activeTag };
    });
    assert(afterDeclineEsc.dialogCount === 0, `Expected dialogs closed on Escape, got ${afterDeclineEsc.dialogCount}`);
    assert(!afterDeclineEsc.bodyText.toLowerCase().includes("cancelled"), "Did not expect 'cancelled' toast on Escape");
    assert(afterDeclineEsc.activeTag !== "BODY" && afterDeclineEsc.activeTag !== null, `Expected non-BODY focus after Escape, got ${afterDeclineEsc.activeTag}`);

    // Verify Escape still closes Command Palette cleanly afterward
    await page.getByRole("button", { name: "Open command palette" }).click();
    const paletteInput = page.locator('[data-component="command-palette"] input');
    await paletteInput.waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
    await page.keyboard.press("Escape");
    await paletteInput.waitFor({ state: "hidden", timeout: scaleTimeout(5_000) });

    // ------------------------------------------------------------------
    // #47, #68, #65, #49: Focus & layering, bidi ApprovalCard, diff height/reason box, 390px sidebar nav
    // ------------------------------------------------------------------
    console.log("[e2e:w1] Testing #47, #68, #65, #49...");
    const textarea = page.locator("textarea.composer-textarea");
    await textarea.fill("Write 2000-line bidi file");
    await textarea.press("Enter");
    // Immediately place focus in composer and keep typing as ApprovalCard mounts
    await textarea.click();
    await textarea.type("draft ");

    const approvalCard = page.locator('[data-component="approval-card"]');
    await approvalCard.waitFor({ state: "visible", timeout: scaleTimeout(10_000) });

    // #47a: ApprovalCard must NOT steal focus from composer
    const activeIsComposer = await page.evaluate(() => document.activeElement?.classList.contains("composer-textarea") === true);
    assert(activeIsComposer, "#47: Expected ApprovalCard not to steal focus from .composer-textarea");
    await textarea.type("kept");
    assert((await textarea.inputValue()) === "draft kept", "#47: Expected composer draft typing to continue unobstructed");
    await textarea.fill("");

    // #47b: Command Palette stacks ABOVE ApprovalCard and captures keyboard focus + Enter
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
        paletteZ: dialog?.closest(".dialog-positioner") ? getComputedStyle(dialog.closest(".dialog-positioner")!).zIndex : "",
        approvalZ: approvalLayer ? getComputedStyle(approvalLayer).zIndex : "",
      };
    });
    assert(paletteFocusAndLayer.activeIsPalette, "#47: Expected focus inside command palette input");
    assert(
      paletteFocusAndLayer.hitInsideDialog,
      `#47: Expected Command Palette to paint above approval dock (paletteZ=${paletteFocusAndLayer.paletteZ}, approvalZ=${paletteFocusAndLayer.approvalZ})`,
    );
    await paletteInput.fill("help");
    await paletteInput.press("Enter");
    await page.locator('[data-component="overlay-surface"]').waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
    assert(await approvalCard.isVisible(), "#47: Pressing Enter in Command Palette must NOT approve/dismiss ApprovalCard");
    await page.locator('[data-component="overlay-surface"] button[aria-label="Close overlay"]').click();
    await page.locator('[data-component="overlay-surface"]').waitFor({ state: "hidden", timeout: scaleTimeout(5_000) });

    // #68 + Review #8: Bidi isolation, control stripping, and DiffView header target path in ApprovalCard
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
    assert(!approvalBidi.text.includes("\u202e"), "#68: ApprovalCard must strip U+202E bidi override");
    assert(
      approvalBidi.diffHeader.includes("notes/reportfdp.sh"),
      `Review #8: Expected ApprovalCard DiffView header to show stripped target path, got ${JSON.stringify(approvalBidi.diffHeader)}`,
    );
    assert(
      approvalBidi.bdis.some((b) => b.text.includes("reportfdp.sh") && b.bidi === "isolate"),
      `#68: Expected <bdi> with unicode-bidi: isolate around path in ApprovalCard, got ${JSON.stringify(approvalBidi.bdis)}`,
    );

    // Review #1: While large 2,000-line Write approval is pending, triggering full-access ui.confirm keeps
    // InteractionDialog topmost (data-dialog-layer="top") and completely unoccluded (no .approval-dock-layer over it or trapped in #root[aria-hidden="true"])
    console.log("[e2e:w1] Testing Review #1 (InteractionDialog unoccluded above pending approval)...");
    await permTrigger.click();
    await page.locator(".dialog-content button", { hasText: "full-access" }).click();
    const confirmYes = page.getByRole("button", { name: "Yes", exact: true });
    await confirmYes.waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
    const confirmLayerCheck = await page.evaluate(() => {
      const dlg = document.querySelector(".dialog-content") as HTMLElement | null;
      const yesBtn = Array.from(dlg?.querySelectorAll("button") ?? []).find((b) => b.textContent?.trim() === "Yes") as HTMLElement | undefined;
      const noBtn = Array.from(dlg?.querySelectorAll("button") ?? []).find((b) => b.textContent?.trim() === "No") as HTMLElement | undefined;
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
    assert(confirmLayerCheck.dialogLayer === "top", `Review #1: Expected InteractionDialog data-dialog-layer="top", got ${confirmLayerCheck.dialogLayer}`);
    assert(confirmLayerCheck.dockLayerCount === 0, "Review #1: Expected .approval-dock-layer to yield while InteractionDialog is active");
    assert(confirmLayerCheck.hitYes && confirmLayerCheck.hitNo, "Review #1: Expected Yes/No buttons in ui.confirm to be top hit targets");
    await page.getByRole("button", { name: "No", exact: true }).click();
    await page.waitForTimeout(200);
    assert(await approvalCard.isVisible(), "Review #1: Pending ApprovalCard should return immediately after declining ui.confirm");

    // #65: Layout geometry check at 1440x900 and 390x844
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
          diffRows: diffLines.querySelectorAll(".diff-line").length,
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
      assert(metrics !== null, `#65 (${label}): Expected approval layout elements present`);
      assert(metrics.diffHeight >= 120, `#65 (${label}): Expected .diff-lines height >= 120px, got ${metrics.diffHeight}`);
      assert(metrics.reasonHeight >= 24, `#65 (${label}): Expected reason input visible height >= 24px, got ${metrics.reasonHeight}`);
      assert(metrics.reasonBottom <= metrics.actionsTop + 2, `#65 (${label}): Reason input overlaps actions (${metrics.reasonBottom} > ${metrics.actionsTop})`);
      assert(metrics.reasonBottom <= metrics.composerTop + 2, `#65 (${label}): Reason input overlaps composer (${metrics.reasonBottom} > ${metrics.composerTop})`);
      assert(metrics.reasonTop >= metrics.dockTop - 1 && metrics.reasonBottom <= metrics.dockBottom + 1, `#65 (${label}): Reason input outside approval-dock bounds`);
      assert(metrics.reasonClickable, `#65 (${label}): Expected denial reason input to be top hit target at center`);
      assert(metrics.denyClickable, `#65 (${label}): Expected Deny button to be top hit target at center`);
    };

    await assertApprovalLayout("1440x900");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(100);
    await assertApprovalLayout("390x844");

    // #49: At 390x844, open mobile sidebar drawer while approval pending -> Plugins / MCP Servers / Settings clickable
    console.log("[e2e:w1] Testing #49 (390px mobile sidebar nav above pending approval)...");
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
        approvalZ: approvalLayer ? getComputedStyle(approvalLayer).zIndex : "",
        sidebarZ: sidebar ? getComputedStyle(sidebar).zIndex : "",
        targets,
      };
    });
    assert(navChecks.behindClass, "#49: Expected .approval-dock-layer to have .behind-drawer when mobile drawer is open");
    assert(navChecks.layerInert, "Review #2: Expected .approval-dock-layer.behind-drawer to be marked inert");
    for (const t of navChecks.targets) {
      assert(t.found && t.hitOk, `#49: Expected sidebar nav button "${t.label}" to be uncovered and clickable at 390px (approvalZ=${navChecks.approvalZ}, sidebarZ=${navChecks.sidebarZ})`);
    }
    // Review #2: Tab from Settings inside drawer cannot leak into inert approval layer, and Escape closes drawer without denying approval
    await page.locator("#sessions-sidebar button", { hasText: "Settings" }).focus();
    await page.keyboard.press("Tab");
    const activeInsideApproval = await page.evaluate(() =>
      Boolean(document.activeElement?.closest(".approval-dock-layer, [data-component='approval-card']")),
    );
    assert(!activeInsideApproval, "Review #2: Tab inside mobile sidebar drawer must not enter inert behind-drawer approval card");
    await page.keyboard.press("Escape");
    await page.locator('[data-component="sidebar-backdrop"]').waitFor({ state: "hidden", timeout: scaleTimeout(5_000) });
    assert(await approvalCard.isVisible(), "Review #2: Escape closing mobile drawer must NOT deny pending approval");

    // Re-open drawer, enter Settings -> Review #9 .with-elevated-approval bottom clearance
    await page.locator('button[aria-controls="sessions-sidebar"]').click();
    await page.locator('[data-component="sidebar-backdrop"]').waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
    await page.locator("#sessions-sidebar button", { hasText: "Settings" }).click();
    await page.locator('[data-component="settings-view"]').waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
    const hasElevatedMgmtPad = await page.evaluate(() =>
      Boolean(document.querySelector(".mgmt-scroll-wrap")?.classList.contains("with-elevated-approval")),
    );
    assert(hasElevatedMgmtPad, "Review #9: Expected .mgmt-scroll-wrap to have .with-elevated-approval while elevated approval is visible");
    await page.getByRole("button", { name: "Back to thread" }).click();
    await page.locator('[data-component="settings-view"]').waitFor({ state: "hidden", timeout: scaleTimeout(5_000) });
    if (await page.locator('[data-component="sidebar-backdrop"]').isVisible().catch(() => false)) {
      await page.locator('[data-component="sidebar-backdrop"]').click({ position: { x: 350, y: 400 } });
      await page.locator('[data-component="sidebar-backdrop"]').waitFor({ state: "hidden", timeout: scaleTimeout(5_000) });
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.waitForTimeout(100);

    // Approve the 2,000-line bidi Write tool call (clicking Mark reviewed first if gated)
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

    // #68 post-completion: check ToolCard header, .file-path-chip, .turn-file-chip, and InspectorPane .change-path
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
        chipDisplay: chipBdi ? getComputedStyle(chipBdi).display : "",
        turnChipsCount: turnChips.length,
        turnChipBdiExists: turnChips.every((el) => el.querySelector("bdi") !== null),
        changePathsCount: changePaths.length,
        changePathBdiExists: changePaths.every((el) => el.querySelector("bdi") !== null),
      };
    });
    assert(postWriteBidi.leaks.length === 0, `#68: Raw U+202E leaked in DOM: ${postWriteBidi.leaks.join(" | ")}`);
    assert(postWriteBidi.titleBdiExists && postWriteBidi.titleText.includes("reportfdp.sh"), `#68: ToolCard title missing isolated <bdi>: ${postWriteBidi.titleText}`);
    assert(postWriteBidi.chipBidi === "isolate" && postWriteBidi.chipText.includes("reportfdp.sh"), `#68: .file-path-chip missing isolated <bdi>: text=${postWriteBidi.chipText} bidi=${postWriteBidi.chipBidi} display=${postWriteBidi.chipDisplay}`);
    if (postWriteBidi.turnChipsCount > 0) {
      assert(postWriteBidi.turnChipBdiExists, "#68: .turn-file-chip missing <bdi>");
    }
    if (postWriteBidi.changePathsCount > 0) {
      assert(postWriteBidi.changePathBdiExists, "#68: Inspector .change-path missing <bdi>");
    }

    // Review #5a: Composer @ mention autocomplete strips/isolates U+202E in workspace filenames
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
    assert(!mentionCheck.text.includes("\u202e"), `Review #5: @ mention popup leaked raw U+202E: ${mentionCheck.text}`);
    assert(mentionCheck.bdiText.includes("reportfdp.sh") && mentionCheck.bdiStyle === "isolate", `Review #5: @ mention popup missing isolated <bdi>: ${JSON.stringify(mentionCheck)}`);
    await textarea.fill("");

    // Review #5b: TerminalToolView isolates bidi controls inside <bdi> + U+202C on <pre class="rich-terminal-out">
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
    assert(termBidi.hasBdi && termBidi.bdiStyle === "isolate", `Review #5: TerminalToolView missing <bdi> isolation: ${JSON.stringify(termBidi)}`);
    assert(termBidi.bdiText.includes("\u202c"), "Review #5: TerminalToolView <bdi> missing U+202C terminator");
    assert(termBidi.unisolatedLeaks.length === 0, `Review #5: TerminalToolView has unisolated U+202E: ${termBidi.unisolatedLeaks.join(",")}`);

    await context.close();
  } finally {
    harness.cleanup();
  }
}

async function verifyHarnessB(browser: import("playwright").Browser, pageErrors: string[], consoleErrors: string[]) {
  const harness = await startMareWebHarness({ fauxScript: harnessBScript, preset: "auto" });
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    attachErrorListeners(page, pageErrors, consoleErrors);

    await openConnectedApp(page, harness.baseUrl, harness.token);

    // ------------------------------------------------------------------
    // #69: 150 KB Markdown message post-GC JS heap check
    // ------------------------------------------------------------------
    console.log("[e2e:w1] Testing #69 (~155 KB Markdown post-GC JS heap)...");
    const cdp = await context.newCDPSession(page);
    await cdp.send("HeapProfiler.enable");
    await cdp.send("HeapProfiler.collectGarbage");
    const heapBefore = (await cdp.send("Runtime.getHeapUsage")) as { usedSize: number; totalSize: number };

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
    const streamDeltaMb = (heapAfterStream.usedSize - heapBefore.usedSize) / (1024 * 1024);
    console.log(`[e2e:w1] #69 heap after stream: ${afterStreamMb.toFixed(2)} MB (delta=${streamDeltaMb.toFixed(2)} MB)`);
    assert(afterStreamMb < 100, `#69: Expected post-GC JS heap < 100 MB after streaming 155 KB Markdown, got ${afterStreamMb.toFixed(2)} MB`);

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
    console.log(`[e2e:w1] #69 heap after reload: ${afterReloadMb.toFixed(2)} MB`);
    assert(afterReloadMb < 100, `#69: Expected post-GC JS heap < 100 MB after reload with 155 KB Markdown, got ${afterReloadMb.toFixed(2)} MB`);

    await context.close();
  } finally {
    harness.cleanup();
  }
}

async function verifyHarnessC(browser: import("playwright").Browser, pageErrors: string[], consoleErrors: string[]) {
  const harness = await startMareWebHarness({ fauxScript: harnessCScript, preset: "auto" });
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    attachErrorListeners(page, pageErrors, consoleErrors);
    await openConnectedApp(page, harness.baseUrl, harness.token);
    await switchToAutoPreset(page);

    // ------------------------------------------------------------------
    // #90 & #96: Unterminated U+202E in Markdown + 30-level quote / 25-level list at 390x844
    // ------------------------------------------------------------------
    console.log("[e2e:w1] Testing #90 & #96 (Markdown bidi isolation + 30-level blockquote / 25-level list at 390px)...");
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
    assert(mdBidiCheck.bdiComputed === "isolate", `#90: Expected <bdi> unicode-bidi: isolate in Markdown paragraph, got ${mdBidiCheck.bdiComputed}`);
    assert(mdBidiCheck.bdiText.includes("\u202c"), "#90: Expected U+202C PDF terminator inside <bdi> isolate");
    assert(
      !mdBidiCheck.bdiText.includes("Normal second line") && mdBidiCheck.pHtml.includes("Normal second line"),
      `#90: Unterminated U+202E leaked onto second line: ${mdBidiCheck.pHtml}`,
    );
    assert(mdBidiCheck.qDepth >= 30, `#96: Expected >= 30 nested blockquotes, got ${mdBidiCheck.qDepth}`);
    assert(mdBidiCheck.ulDepth >= 25, `#96: Expected >= 25 nested ul lists, got ${mdBidiCheck.ulDepth}`);

    // Review #3: Nested list Mermaid diagram renders SVG after streaming finishes (streaming: true -> false)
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
    assert(
      overflowMetrics.timelineScrollWidth <= overflowMetrics.timelineClientWidth,
      `#96: .timeline-scroll horizontal overflow at 390px (${overflowMetrics.timelineScrollWidth} > ${overflowMetrics.timelineClientWidth})`,
    );
    assert(
      overflowMetrics.docScrollWidth <= overflowMetrics.innerWidth,
      `#96: document horizontal overflow at 390px (${overflowMetrics.docScrollWidth} > ${overflowMetrics.innerWidth})`,
    );
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.waitForTimeout(100);

    // ------------------------------------------------------------------
    // #97: 2,000-line Write, Read, Edit, Bash expanded ToolCard height cap
    // ------------------------------------------------------------------
    console.log("[e2e:w1] Testing #97 (2,000-line Write & Read height cap comparable to Edit & Bash)...");
    await freshTextarea.fill("Execute 2000-line Write, Read, Edit, Bash");
    await freshTextarea.press("Enter");
    try {
      await page.waitForFunction(
        () =>
          document.body.innerText.includes("All 4 2000-line tools finished.") &&
          document.querySelector('[data-component="mare-app"]')?.getAttribute("data-busy") === "false",
        null,
        { timeout: scaleTimeout(15_000) },
      );
    } catch (err) {
      const diag = await page.evaluate(() => ({
        busy: document.querySelector('[data-component="mare-app"]')?.getAttribute("data-busy"),
        hasApproval: Boolean(document.querySelector('[data-component="approval-card"]')),
        cards: Array.from(document.querySelectorAll('[data-component="tool-card"] .collapsible-title')).map((el) => el.textContent),
        tailText: document.body.innerText.slice(-800),
      }));
      throw new Error(`#97 wait timed out: ${JSON.stringify(diag)} (${String(err)})`);
    }

    const cardCount = await page.locator('[data-component="tool-card"]').count();
    assert(cardCount === 4, `#97: Expected 4 ToolCards (Write, Read, Edit, Bash), got ${cardCount}`);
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
    console.log(`[e2e:w1] #97 tool heights: ${JSON.stringify(toolHeights)}`);
    const writeCard = toolHeights.find((t) => t.title.startsWith("Write("));
    const readCard = toolHeights.find((t) => t.title.startsWith("Read("));
    assert(writeCard && writeCard.cardHeight < 700, `#97: Write card height uncapped (${writeCard?.cardHeight}px)`);
    assert(readCard && readCard.cardHeight < 700, `#97: Read card height uncapped (${readCard?.cardHeight}px)`);
    assert(
      writeCard.preClientHeight !== null && writeCard.preClientHeight <= 365 && (writeCard.preScrollHeight ?? 0) > 5000,
      `#97: Write <pre> should stay <= 360px scrollable over 2,000 lines: ${JSON.stringify(writeCard)}`,
    );
    assert(
      readCard.preClientHeight !== null && readCard.preClientHeight <= 365 && (readCard.preScrollHeight ?? 0) > 5000,
      `#97: Read <pre> should stay <= 360px scrollable over 2,000 lines: ${JSON.stringify(readCard)}`,
    );

    await context.close();
  } finally {
    harness.cleanup();
  }
}

async function verifyHarnessD(browser: import("playwright").Browser, pageErrors: string[], consoleErrors: string[]) {
  const harness = await startMareWebHarness({ fauxScript: harnessDScript, preset: "auto" });
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    attachErrorListeners(page, pageErrors, consoleErrors);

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

    // ------------------------------------------------------------------
    // #48: Large seq 1 150000 output + page reload recovery (no blank timeline, no 'Sync error')
    // ------------------------------------------------------------------
    console.log("[e2e:w1] Testing #48 (seq 1 150000 + page reload recovery)...");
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
    await page.waitForTimeout(250);

    const reloadState = await page.evaluate(() => ({
      bodyText: document.body.innerText,
      toolCount: document.querySelectorAll('[data-component="tool-card"]').length,
    }));
    const baselineTooLargeSeen = wsFrames.some(
      (f) => f.dir === "in" && f.payload.includes("baseline.item_too_large"),
    );
    const listItemsFallbackSeen = wsFrames.some(
      (f) => f.dir === "out" && f.payload.includes('"session.list_items"'),
    );
    console.log(
      `[e2e:w1] #48 reload: baseline.item_too_large=${baselineTooLargeSeen}, session.list_items=${listItemsFallbackSeen}, toolCount=${reloadState.toolCount}`,
    );
    assert(baselineTooLargeSeen, "#48: Expected real mare server to return baseline.item_too_large on reload");
    assert(listItemsFallbackSeen, "#48: Expected mare-web to recover via session.list_items fallback");
    assert(!reloadState.bodyText.includes("What are we building?"), "#48: Reload must NOT blank timeline back to empty welcome screen");
    assert(!reloadState.bodyText.includes("Sync error"), "#48: Reload must NOT show 'Sync error'");
    assert(reloadState.bodyText.includes("Run huge seq 1 150000") && reloadState.toolCount >= 2, "#48: Expected persisted conversation and tool cards after reload");

    await context.close();
  } finally {
    harness.cleanup();
  }
}

const browser = await chromium.launch({ headless: true });
try {
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];

  await verifyHarnessA(browser, pageErrors, consoleErrors);
  await verifyHarnessB(browser, pageErrors, consoleErrors);
  await verifyHarnessC(browser, pageErrors, consoleErrors);
  await verifyHarnessD(browser, pageErrors, consoleErrors);

  assert(pageErrors.length === 0 && consoleErrors.length === 0, `Browser errors: ${[...pageErrors, ...consoleErrors].join("; ")}`);
  console.log("[e2e:w1] ALL 10 W1 ISSUES VERIFIED LIVE PASS (#47, #48, #49, #54, #65, #68, #69, #90, #96, #97).");
} finally {
  await browser.close();
}
