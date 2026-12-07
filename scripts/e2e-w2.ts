import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Page } from "playwright";
import { scaleTimeout, startMareWebHarness } from "./mare-harness";

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) {
    throw new Error(`Assertion failed: ${msg}`);
  }
}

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
  {
    text: "Alpha turn 1 completed cleanly.",
  },
  {
    reasoning: "Preparing a write tool call that triggers approval in read-only preset.",
    text: "Need approval to write file.",
    tool_calls: [{ name: "write", arguments: { path: "w2-approved.txt", content: "approved-w2\n" } }],
  },
  {
    text: "Command finished cleanly.",
  },
  {
    text: "Literal XML check noted cleanly.",
  },
  {
    text: "Mention check noted cleanly.",
  },
  {
    text: "Forked child persisted turn.",
  },
  {
    text: "Tab 2 follow-up after archive.",
  },
  {
    text: "Fork1 level turn completed.",
  },
  {
    text: "Fork2 deep turn completed.",
  },
];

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

async function runRealMareW2Suite() {
  const harness = await startMareWebHarness({
    fauxScript,
    preset: "read-only",
    extraPlugins: { "w2-e2e": w2PluginScript },
  });
  writeFileSync(join(harness.wsDir, "my space file.txt"), "Content inside file with spaces\n", "utf8");
  writeFileSync(join(harness.wsDir, "plain.txt"), "Plain attached file content\n", "utf8");

  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
    page.on("console", (m) => {
      if (m.type() === "error") errors.push(`console.error: ${m.text()}`);
    });

    console.log("[e2e:w2] 1. Loading workbench against real mare host...");
    await page.goto(`${harness.baseUrl}/ui/?token=${encodeURIComponent(harness.token)}`);
    await waitForConnected(page);

    const textarea = page.locator("textarea.composer-textarea");
    await textarea.focus();

    // #52: Typing '?' as first character inside focused composer inserts literal '?'
    console.log("[e2e:w2] 2. Checking #52 literal '?' in composer...");
    await page.keyboard.press("?");
    assert((await textarea.inputValue()) === "?", "#52: expected literal '?' in textarea");
    assert(
      (await page.locator('[data-component="command-palette"][role="dialog"]').count()) === 0,
      "#52: '?' inside composer must not open command palette",
    );
    await textarea.fill("");

    // #58: /clone on empty/unpersisted session shows clear notice instead of opaque error
    console.log("[e2e:w2] 3. Checking #58 /clone on empty session...");
    await textarea.fill("/clone");
    await textarea.press("Enter");
    await page.waitForFunction(
      () => document.body.innerText.toLowerCase().includes("send a message first"),
      null,
      { timeout: scaleTimeout(8_000) },
    );

    // #70: /session forwards cleanly to commands.run instead of /resume (opens session info overlay on host)
    console.log("[e2e:w2] 4. Checking #70 /session forwarding...");
    await textarea.fill("/session");
    await textarea.press("Enter");
    await page.locator('[data-component="overlay-surface"]').waitFor({ state: "visible", timeout: scaleTimeout(8_000) });
    assert(
      await page.evaluate(() => !document.body.innerText.includes("Use the sidebar or Command Palette")),
      "#70: /session must not be hijacked by /resume handler",
    );
    await page.keyboard.press("Escape");
    await page.locator('[data-component="overlay-surface"]').waitFor({ state: "hidden", timeout: scaleTimeout(5_000) });
    await textarea.focus();

    // Send first real turn on s1 -> creates prompt history (#80) + first-prompt preview (#93)
    console.log("[e2e:w2] 5. Sending Turn 1 + checking #80 history & #93 preview...");
    await textarea.fill("First alpha prompt for preview");
    await page.locator('button[aria-label="Send"]:not([disabled])').waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
    await textarea.press("Enter");
    try {
      await page.waitForFunction(
        () => document.body.innerText.includes("Alpha turn 1 completed cleanly."),
        null,
        { timeout: scaleTimeout(10_000) },
      );
    } catch {
      const diag = await page.evaluate(() => ({
        val: document.querySelector<HTMLTextAreaElement>("textarea.composer-textarea")?.value,
        busy: document.querySelector('[data-component="mare-app"]')?.getAttribute("data-busy"),
        sync: document.querySelector('[data-component="mare-app"]')?.getAttribute("data-sync-state"),
        toasts: Array.from(document.querySelectorAll(".toast-item")).map((t) => t.textContent),
        msgs: Array.from(document.querySelectorAll(".msg-user, .msg-assistant")).map((m) => m.textContent),
      }));
      throw new Error(`Step 5 timeout; diag=${JSON.stringify(diag)}`);
    }
    // #60: focus remains in composer after clicking Send button / submit
    await textarea.fill("Check Send button focus");
    const sendBtn = page.locator('button[aria-label="Send"]');
    await sendBtn.click();
    await page.waitForFunction(
      () => document.body.innerText.includes("Command finished cleanly.") || document.body.innerText.includes("Need approval"),
      null,
      { timeout: scaleTimeout(10_000) },
    );
    const activeAfterSend = await page.evaluate(() => document.activeElement?.className ?? "");
    assert(activeAfterSend.includes("composer-textarea"), `#60: expected focus in composer after Send button, got ${activeAfterSend}`);

    // #83: Background approval pending + open Settings -> Escape returns to thread view
    console.log("[e2e:w2] 6. Checking #83 Escape in Settings with background approval + #87 ApprovalCard deny Enter + #60 Allow-once...");
    const approvalCard = page.locator('[data-component="approval-card"]');
    await approvalCard.waitFor({ state: "visible", timeout: scaleTimeout(10_000) });
    await page.getByRole("button", { name: "Settings" }).click();
    await page.locator(".mgmt-scroll-wrap").waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
    await page.locator(".mgmt-scroll-wrap button").first().focus();
    await page.keyboard.press("Escape");
    await page.locator(".mgmt-scroll-wrap").waitFor({ state: "hidden", timeout: scaleTimeout(5_000) });
    assert(await approvalCard.isVisible(), "#83: expected thread & approval card back after Escape in Settings");

    // #60: Allow once -> focus recovers cleanly (not stuck on <body>)
    await approvalCard.getByRole("button", { name: "Allow once" }).click();
    await page.waitForFunction(
      () => document.body.innerText.includes("Command finished cleanly."),
      null,
      { timeout: scaleTimeout(10_000) },
    );
    const activeAfterAllow = await page.evaluate(() => document.activeElement?.tagName ?? "NONE");
    assert(activeAfterAllow !== "BODY", `#60: focus lost to BODY after Allow once`);

    // #92: Literal <file path="..."> XML in prompt must NOT be stripped into attachment pill
    console.log("[e2e:w2] 7. Checking #92 literal <file> XML vs #59 quoted @ mention...");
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
    assert(literalStillVisible, "#92: literal <file> tag body must remain visible in user timeline message");

    // #59: @ mention with space quotes path @"my space file.txt"
    await textarea.focus();
    await page.keyboard.type('Inspect @"my space');
    const spaceMention = page.locator('[data-component="mention-popup"] .slash-item', { hasText: "my space file.txt" });
    await spaceMention.waitFor({ state: "visible", timeout: scaleTimeout(8_000) });
    await page.waitForTimeout(200);
    await spaceMention.click();
    const afterMentionVal = await textarea.inputValue();
    assert(
      afterMentionVal.includes('@"my space file.txt" '),
      `#59: expected quoted @ mention insertion, got: ${afterMentionVal}`,
    );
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
    assert(mentionPillVisible, '#59/#92: host-attached @"my space file.txt" should appear on last user message');

    // #51: Header inline session rename Escape discards vs Enter commits once
    console.log("[e2e:w2] 8. Checking #51 header rename Escape vs Enter + #57 cross-tab sync...");
    const titleBtn = page.locator('button[title*="Click to rename"]');
    await titleBtn.click();
    const renameInput = page.locator('input[aria-label="Rename session"]');
    await renameInput.fill("Should Discard");
    await renameInput.press("Escape");
    await page.waitForTimeout(100);
    assert(
      !(await titleBtn.innerText()).includes("Should Discard"),
      "#51: Escape must discard inline rename without updating title",
    );
    await titleBtn.click();
    await renameInput.fill("W2 Primary Session");
    await renameInput.press("Enter");
    await page.waitForFunction(
      () => document.querySelector('button[title*="Click to rename"]')?.textContent?.includes("W2 Primary Session"),
      null,
      { timeout: scaleTimeout(8_000) },
    );

    // #57: Open second tab in same context -> sees renamed session immediately via BroadcastChannel / catalog
    const tab2 = await context.newPage();
    await tab2.goto(`${harness.baseUrl}/ui/?token=${encodeURIComponent(harness.token)}`);
    await waitForConnected(tab2);
    await tab2.waitForFunction(
      () => document.body.innerText.includes("W2 Primary Session"),
      null,
      { timeout: scaleTimeout(8_000) },
    );
    // /name on tab 1 propagates live to tab 2
    await textarea.fill("/name Renamed From Tab1");
    await textarea.press("Enter");
    await tab2.waitForFunction(
      () => document.body.innerText.includes("Renamed From Tab1"),
      null,
      { timeout: scaleTimeout(8_000) },
    );
    await tab2.close();

    // #80: Attachment deduplication + #50 / #80 per-session draft, attachment & history persistence across session switch + reload
    console.log("[e2e:w2] 9. Checking #50 & #80 attachment dedup, draft persistence, and ArrowUp history across reload...");
    const fileInput = page.locator('input[type="file"]');
    const dupFile = { name: "plain.txt", mimeType: "text/plain", buffer: Buffer.from("Hello attachment bytes") };
    await fileInput.setInputFiles([dupFile]);
    await page.locator(".composer-attachment-chip").first().waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
    await fileInput.setInputFiles([dupFile]);
    await page.waitForTimeout(150);
    assert(
      (await page.locator(".composer-attachment-chip").count()) === 1,
      "#80: identical attachment uploaded twice must deduplicate to 1 chip",
    );
    await textarea.fill("Unsent draft in W2 Primary");
    await page.waitForTimeout(200);

    // Create second session -> verify zero draft/attachment leakage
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
    assert((await textarea.inputValue()) === "", `#50: new session must not inherit previous session's draft, got: ${await textarea.inputValue()}`);
    assert((await page.locator(".composer-attachment-chip").count()) === 0, "#50: new session must not inherit attachments");

    // Switch back via double-click (#58 dedup guard) + reload page -> draft, attachment & history survive
    const primaryRow = page.locator(".session-item-select", { hasText: "Renamed From Tab1" }).first();
    await primaryRow.dblclick();
    await page.waitForFunction(
      () => document.querySelector<HTMLTextAreaElement>("textarea.composer-textarea")?.value === "Unsent draft in W2 Primary",
      null,
      { timeout: scaleTimeout(8_000) },
    );
    assert((await page.locator(".composer-attachment-chip").count()) === 1, "#50: attachment should restore on switch back");

    await page.reload();
    await waitForConnected(page);
    assert(
      (await textarea.inputValue()) === "Unsent draft in W2 Primary",
      "#50: unsent composer draft must survive page reload",
    );
    assert(
      (await page.locator(".composer-attachment-chip").count()) === 1,
      "#50: attachment metadata must survive page reload",
    );
    // #60: removing attachment chip returns focus to composer textarea
    await page.locator('.composer-attachment-chip button[aria-label^="Remove attachment"]').click();
    const activeAfterRmAttach = await page.evaluate(() => document.activeElement?.className ?? "");
    assert(activeAfterRmAttach.includes("composer-textarea"), "#60: remove attachment returns focus to composer");

    // #50/#80: >512 KB local attachment without path is NOT restored as a hollow chip after reload
    await textarea.fill("");
    const bigBuf = Buffer.alloc(600 * 1024, "a");
    await fileInput.setInputFiles([{ name: "big-600k.log", mimeType: "text/plain", buffer: bigBuf }]);
    await page.locator(".composer-attachment-chip", { hasText: "big-600k.log" }).waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
    await page.reload();
    await waitForConnected(page);
    assert(
      (await page.locator(".composer-attachment-chip").count()) === 0,
      "#50/#80: >512 KB local attachment must not persist as a hollow chip across reload",
    );
    assert(
      await page.locator('button[aria-label="Send"]').isDisabled(),
      "#50/#80: Send button must remain disabled when only oversized attachment was dropped on reload",
    );
    await page.waitForFunction(
      () => document.body.innerText.includes("big-600k.log"),
      null,
      { timeout: scaleTimeout(5_000) },
    );

    // #80: ArrowUp recalls prompt history saved before reload
    await textarea.fill("");
    await textarea.press("ArrowUp");
    const recalled = await textarea.inputValue();
    assert(recalled.length > 0, `#80: expected ArrowUp to recall persisted session history after reload, got empty`);
    await textarea.fill("");

    // #58 & #93: Timeline Fork creates child session, persists across reload even when inactive, and opens directly as a forked thread
    console.log("[e2e:w2] 10. Checking #58 / #93 fork visibility, reload while inactive, & #60 Fork focus...");
    const forkTurnWrap = page.locator('.entry-turn-wrap:has(button[aria-label="Fork from here"])').first();
    await forkTurnWrap.hover();
    await forkTurnWrap.locator('button[aria-label="Fork from here"]').click();
    try {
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
    } catch {
      const diag = await page.evaluate(() => ({
        conn: document.querySelector('[data-component="mare-app"]')?.getAttribute("data-connection-state"),
        sync: document.querySelector('[data-component="mare-app"]')?.getAttribute("data-sync-state"),
        toasts: Array.from(document.querySelectorAll(".toast-item")).map((t) => t.textContent),
        active: document.querySelector(".session-item.active, .sidebar-tree-child.active")?.textContent,
      }));
      throw new Error(`#58/#93 fork did not settle; diag=${JSON.stringify(diag)}`);
    }
    const forkActiveVisible = await page.locator(".sidebar-tree-child.active").first().isVisible();
    assert(forkActiveVisible, "#58/#93: newly forked session must be visible & active in sidebar");

    // Persist forked child on disk, switch to a third thread S3, reload page, and reopen inactive forked child
    const beforeForkAsst = await page.locator(".msg-assistant").count();
    await textarea.fill("Persist forked child turn");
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
    await waitForConnected(page);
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

    // #53 & #57: Two tabs on same forked child session -> /archive on Tab 1 retires Tab 2 off closed session
    console.log("[e2e:w2] 11. Checking #53/#57 two-tab /archive sync & #95 graphical archive/unarchive...");
    const forkedUrl = page.url();
    const syncTab2 = await context.newPage();
    await syncTab2.goto(forkedUrl);
    await waitForConnected(syncTab2);
    await syncTab2.waitForFunction(
      () => document.body.innerText.includes("Persist forked child turn"),
      null,
      { timeout: scaleTimeout(8_000) },
    );

    await textarea.fill("/archive");
    await textarea.press("Enter");
    // Wait for /archive to finish retiring the forked child on BOTH Tab 1 and Tab 2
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
    ).catch(async () => {
      const diag = await syncTab2.evaluate(() => ({
        conn: document.querySelector('[data-component="mare-app"]')?.getAttribute("data-connection-state"),
        sync: document.querySelector('[data-component="mare-app"]')?.getAttribute("data-sync-state"),
        activeTitle: document.querySelector('button[title*="Click to rename"]')?.textContent,
        rows: Array.from(document.querySelectorAll(".session-row")).map((r) => r.textContent),
        toasts: Array.from(document.querySelectorAll(".toast-item")).map((t) => t.textContent),
        taDisabled: document.querySelector<HTMLTextAreaElement>("textarea.composer-textarea")?.disabled,
        taPlaceholder: document.querySelector<HTMLTextAreaElement>("textarea.composer-textarea")?.placeholder,
      }));
      throw new Error(`#53/#57 syncTab2 did not settle after /archive; diag=${JSON.stringify(diag)}`);
    });
    const beforeTab2Asst = await syncTab2.locator(".msg-assistant").count();
    const tab2Ta = syncTab2.locator("textarea.composer-textarea");
    await tab2Ta.fill("Follow-up after archive from Tab 2");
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
    // Let archive transition's finally/microtasks flush cleanly
    await page.waitForTimeout(100);
    const primarySessionRow = page.locator('.session-row:has-text("Renamed From Tab1")').first();
    await primarySessionRow.hover();
    const archiveRowBtn = primarySessionRow.locator('button[aria-label^="Archive session"]');
    await archiveRowBtn.click();
    try {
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
    } catch {
      const diag = await page.evaluate(() => ({
        toasts: Array.from(document.querySelectorAll(".toast-item")).map((t) => t.textContent),
        rows: Array.from(document.querySelectorAll(".session-row")).map((r) => r.textContent),
      }));
      throw new Error(`#95 archive failed; diag=${JSON.stringify(diag)}`);
    }
    await page.getByRole("button", { name: "Archived sessions" }).click();
    await page.waitForFunction(
      () => document.body.innerText.includes("Renamed From Tab1"),
      null,
      { timeout: scaleTimeout(8_000) },
    );
    const archivedRow = page.locator('[data-archived-session-id]:has-text("Renamed From Tab1")').first();
    await archivedRow.hover();
    await archivedRow.locator('button[aria-label^="Unarchive session"]').click();
    try {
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
    } catch {
      const diag = await page.evaluate(() => ({
        toasts: Array.from(document.querySelectorAll(".toast-item")).map((t) => t.textContent),
        activeRows: Array.from(document.querySelectorAll(".session-row:not([data-archived-session-id])")).map((r) => r.textContent),
        archivedRows: Array.from(document.querySelectorAll("[data-archived-session-id]")).map((r) => r.textContent),
      }));
      throw new Error(`#95 unarchive failed; diag=${JSON.stringify(diag)}`);
    }

    // #58/#93 (multi-level forks ParentS1 -> Fork1 -> Fork2) & #53 (/archive on unsaved empty session stays put)
    console.log("[e2e:w2] 11b. Checking #58/#93 multi-level fork reload & #53 /archive on unsaved empty thread...");
    const restoredParentRow = page.locator('.session-row:has-text("Renamed From Tab1")').first();
    await restoredParentRow.locator("button.session-item-select").click();
    await page.waitForFunction(
      () => document.querySelector(".session-item.active")?.textContent?.includes("Renamed From Tab1") &&
        document.querySelector('[data-component="mare-app"]')?.getAttribute("data-sync-state") === "live",
      null,
      { timeout: scaleTimeout(8_000) },
    );
    await textarea.fill("/clone");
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
    try {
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
    } catch {
      const diag = await page.evaluate(() => ({
        val: document.querySelector<HTMLTextAreaElement>("textarea.composer-textarea")?.value,
        busy: document.querySelector('[data-component="mare-app"]')?.getAttribute("data-busy"),
        sync: document.querySelector('[data-component="mare-app"]')?.getAttribute("data-sync-state"),
        toasts: Array.from(document.querySelectorAll(".toast-item")).map((t) => t.textContent),
        msgs: Array.from(document.querySelectorAll(".msg-user, .msg-assistant")).map((m) => m.textContent?.slice(0, 60)),
      }));
      throw new Error(`Step 11b Fork2 turn timeout; diag=${JSON.stringify(diag)}`);
    }

    // #53: Create unsaved empty session -> /archive must warn "Nothing saved to archive" and stay on the empty session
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
    assert(
      !stayedUnsaved.activeTitle.includes("Renamed From Tab1") && !stayedUnsaved.hasDeepTurn && !stayedUnsaved.hasFork1Turn,
      `#53: /archive on unsaved empty session must stay on empty thread, got ${JSON.stringify(stayedUnsaved)}`,
    );

    // Reload page -> expand Renamed From Tab1 -> both Fork1 and Fork2 (depth=2) are visible and clickable
    await page.reload();
    await waitForConnected(page);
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

    // #55, #60, #77, #87: Command Palette Alt+X toggle (from non-input -> closes while filter focused), backdrop focus, StatusBar picker focus, ui.confirm y/n, ui.editor Ctrl+Enter & dirty Escape
    console.log("[e2e:w2] 12. Checking #55/#60/#77 shortcuts & focus + #87 live ui.confirm / ui.editor...");
    const headerBtn = page.locator('[data-component="mare-app"] header button').first();
    await headerBtn.focus();
    await page.keyboard.press("Alt+x");
    const palette = page.locator('[data-component="command-palette"][role="dialog"]');
    await palette.waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
    // #55: Ctrl+I / Ctrl+F ignored while modal open
    await page.keyboard.press("Control+f");
    await page.keyboard.press("Control+i");
    assert((await page.locator('input[aria-label="Search transcript"]').count()) === 0, "#55: Ctrl+F ignored when modal open");
    assert((await page.locator(".inspector-pane:not(.collapsed)").count()) === 0, "#55: Ctrl+I ignored when modal open");
    // #77: Alt+X closes palette even when filter input is focused, and #60 restores focus
    await page.keyboard.press("Alt+x");
    await palette.waitFor({ state: "hidden", timeout: scaleTimeout(5_000) });
    await page.waitForTimeout(80);
    const altXFocusDiag = await page.evaluate(() => ({
      tag: document.activeElement?.tagName,
      cls: document.activeElement?.className,
    }));
    assert(altXFocusDiag.tag !== "BODY", `#60/#77: Alt+X close must restore focus off BODY, got ${JSON.stringify(altXFocusDiag)}`);

    // Backdrop click on Command Palette from composer restores composer focus (#60)
    await textarea.focus();
    await page.keyboard.press("Control+k");
    await palette.waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
    await page.waitForTimeout(80);
    await page.mouse.click(10, 10);
    await palette.waitFor({ state: "hidden", timeout: scaleTimeout(5_000) });
    await page.waitForTimeout(80);
    assert((await page.evaluate(() => document.activeElement?.className ?? "")).includes("composer-textarea"), "#60: palette backdrop click restores composer focus");

    // #60: StatusBar permission picker focus return
    await page.locator('button[title="Switch permission preset"]').click();
    await page.locator('.dialog-content:not([data-closed]) button', { hasText: "AUTO · auto" }).click();
    await page.waitForTimeout(100);
    assert((await page.evaluate(() => document.activeElement?.tagName ?? "")) !== "BODY", "#60: permission pick must not drop focus to BODY");

    // #60: Search close focus + Toast dismiss focus
    await textarea.focus();
    await page.keyboard.press("Control+f");
    await page.locator('input[aria-label="Search transcript"]').waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
    await page.locator('button[aria-label="Close transcript search"]').click();
    assert((await page.evaluate(() => document.activeElement?.className ?? "")).includes("composer-textarea"), "#60: close search restores composer focus");

    // #87: Live /w2-confirm responds to 'y'
    await textarea.fill("/w2-confirm");
    await textarea.press("Enter");
    await page.locator('.dialog-content:not([data-closed])').waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
    await page.waitForTimeout(50);
    await page.keyboard.press("y");
    await page.waitForFunction(() => document.body.innerText.includes("w2-confirm-yes"), null, { timeout: scaleTimeout(5_000) });
    await page.locator('.dialog-content').waitFor({ state: "hidden", timeout: scaleTimeout(5_000) });

    // #87: Live /w2-editor dirty Escape asks confirmation, Ctrl+Enter submits
    await textarea.fill("/w2-editor");
    await textarea.press("Enter");
    const edTa = page.locator('.dialog-content:not([data-closed]) textarea');
    try {
      await edTa.waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
    } catch {
      const edDiag = await page.evaluate(() => ({
        toasts: Array.from(document.querySelectorAll(".toast-item")).map((t) => t.textContent),
        dialogs: document.querySelectorAll(".dialog-content").length,
      }));
      throw new Error(`#87 live /w2-editor failed: ${JSON.stringify(edDiag)}`);
    }
    await edTa.fill("edited live text");
    await edTa.press("Escape");
    await page.waitForFunction(() => document.body.innerText.includes("Discard"), null, { timeout: scaleTimeout(3_000) });
    await edTa.press("Control+Enter");
    await page.waitForFunction(() => document.body.innerText.includes("w2-editor-saved:edited live text"), null, { timeout: scaleTimeout(5_000) });

    assert(errors.length === 0, `Unexpected browser errors in real mare suite: ${errors.join(" | ")}`);
    console.log("[e2e:w2] Real mare W2 suite passed!");
  } finally {
    await browser.close();
    await harness.cleanup();
  }
}

async function runMockedW2DialogsAndSubagentsSuite() {
  console.log("[e2e:w2] 13. Running live browser checks for #61, #62, #63, #64, #60 (steer), #87 (deny Enter), #99...");
  // Use Playwright against the production built web-ui or startMareWebHarness? Notice we can start a lightweight HTTP/WS RPC server just like e2e-plugins.ts!
  const { readFileSync, existsSync } = await import("node:fs");
  const { resolve, extname } = await import("node:path");
  const distDir = resolve(import.meta.dir, "..", "plugins", "web-ui", "dist");
  const MIME: Record<string, string> = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".svg": "image/svg+xml",
    ".json": "application/json",
  };
  const sockets = new Set<any>();
  const rpcLog: any[] = [];
  const rpcResponses = new Map<number, any>();
  const planMd = "# Migration Plan\n\n- Step 1: Audit\n- Step 2: Migrate\n\n" + Array.from({ length: 30 }, (_, i) => `Line ${i}: detailed specification notes`).join("\n\n");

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
      open(ws) {
        sockets.add(ws);
      },
      close(ws) {
        sockets.delete(ws);
      },
      message(ws, raw) {
        const msg = JSON.parse(String(raw));
        rpcLog.push(msg);
        if (!msg.method) {
          if (typeof msg.id === "number") rpcResponses.set(msg.id, msg);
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
            data: [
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
            ],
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
    },
  });

  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
    await page.goto(`http://127.0.0.1:${server.port}/ui/`);
    await waitForConnected(page);
    await page.locator('[data-component="subagent-run-card"]').waitFor({ state: "visible", timeout: scaleTimeout(8_000) });
    const wsClient = Array.from(sockets)[0];

    // #99: cancelled subagent omits 'cancelled: cancelled'
    assert(!(await page.locator('[data-component="subagent-run-card"]').innerText()).includes("cancelled: cancelled"), "#99: redundant cancelled: cancelled should be omitted");

    // #60 & #99: Steer focuses input, Escape closes steer form
    await page.locator('[data-component="subagent-run-card"] button:has-text("Steer")').click();
    const steerInput = page.locator('input[aria-label^="Steer prompt"]');
    await steerInput.waitFor({ state: "visible", timeout: scaleTimeout(3_000) });
    assert(await steerInput.evaluate((el) => document.activeElement === el), "#60: Steer click must focus steer input");
    await steerInput.press("Escape");
    await steerInput.waitFor({ state: "hidden", timeout: scaleTimeout(3_000) });

    // #99: Cancel prompts alertdialog confirmation
    await page.locator('[data-component="subagent-run-card"] button:has-text("Cancel")').click();
    const cancelDlg = page.locator('[data-component="cancel-subagent-dialog"][role="alertdialog"]');
    await cancelDlg.waitFor({ state: "visible", timeout: scaleTimeout(3_000) });
    assert(!rpcLog.some((m) => m.method === "subagent.cancel"), "#99: subagent.cancel must not send before confirmation");
    await cancelDlg.getByRole("button", { name: "Cancel subagent" }).click();
    await cancelDlg.waitFor({ state: "hidden", timeout: scaleTimeout(3_000) });
    assert(rpcLog.some((m) => m.method === "subagent.cancel"), "#99: subagent.cancel sends after confirmation");

    // #61, #62, #64: Plan review deduplication, scrollTop=0, parked hover protection, Home/End, Escape clears filter, tab ']', footer 'w'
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
    await page.locator('.dialog-content:not([data-closed])').waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
    const diag = await page.evaluate(() => ({
      scrollTop: document.querySelector<HTMLElement>(".dialog-body")?.scrollTop ?? -1,
      hasSelectBody: Boolean(document.querySelector(".select-body")),
      hasPreviewPane: Boolean(document.querySelector(".select-preview-pane")),
    }));
    assert(diag.scrollTop === 0, `#64: expected dialog-body scrollTop === 0, got ${diag.scrollTop}`);
    assert(!diag.hasSelectBody && diag.hasPreviewPane, "#64: expected duplicate .select-body omitted when .select-preview-pane matches");

    // #62: Parked mouse over Option Four must not override ArrowDown keyboard navigation
    const opt4Box = await page.locator('[role="option"]', { hasText: "Option Four" }).boundingBox();
    assert(opt4Box, "Option Four boundingBox");
    await page.mouse.move(opt4Box.x + opt4Box.width / 2, opt4Box.y + opt4Box.height / 2);
    await page.keyboard.press("ArrowDown");
    await page.waitForTimeout(80);
    const selAfterDown = await page.locator('[role="option"][aria-selected="true"]').innerText();
    assert(selAfterDown.includes("Revise"), `#62: stationary mouse hover hijacked ArrowDown selection -> ${selAfterDown}`);

    // #61: Escape clears non-empty filter before dismissing; Home/End & ] tab switch & w action key
    const filterInput = page.locator('.dialog-content:not([data-closed]) input');
    await filterInput.fill("Four");
    await filterInput.press("Escape");
    assert((await filterInput.inputValue()) === "", "#61: Escape must clear non-empty filter first");
    assert(await page.locator('.dialog-content:not([data-closed])').isVisible(), "#61: dialog stays open after filter Escape");
    await filterInput.press("End");
    assert((await page.locator('[role="option"][aria-selected="true"]').innerText()).includes("Option Four"), "#61: End selects last option");
    await filterInput.press("Home");
    assert((await page.locator('[role="option"][aria-selected="true"]').innerText()).includes("Approve"), "#61: Home selects first option");
    await filterInput.press("]");
    assert((await page.locator('.dialog-content:not([data-closed]) [role="tab"][aria-selected="true"]').innerText()).includes("Raw"), "#61: ']' switches tab");
    await page.locator('.dialog-content:not([data-closed]) [role="option"]').first().focus();
    await page.keyboard.press("w");
    await page.locator('.dialog-content:not([data-closed])').waitFor({ state: "hidden", timeout: scaleTimeout(5_000) });

    // #61: Follow-up Playwright probes for Enter with plain action keys, allow_search=false, Tab roving focus, Escape filter exit, and multi-select Ctrl+Space
    // A) keys=[w, ctrl+d] -> ArrowDown x2 -> Enter submits index 2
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
    await page.locator('.dialog-content:not([data-closed])').waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await page.waitForTimeout(40);
    assert(
      (await page.evaluate(() => document.activeElement?.id)) === "select-opt-2",
      "#61: ArrowDown x2 must sync DOM focus to #select-opt-2",
    );
    await page.keyboard.press("Enter");
    await page.locator('.dialog-content:not([data-closed])').waitFor({ state: "hidden", timeout: scaleTimeout(5_000) });
    assert(rpcResponses.get(9511)?.result?.index === 2, `#61: expected Enter to submit index 2, got ${JSON.stringify(rpcResponses.get(9511))}`);

    // B) allow_search=false -> ArrowDown x2 -> Enter submits index 2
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
    await page.locator('.dialog-content:not([data-closed])').waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await page.waitForTimeout(40);
    await page.keyboard.press("Enter");
    await page.locator('.dialog-content:not([data-closed])').waitFor({ state: "hidden", timeout: scaleTimeout(5_000) });
    assert(rpcResponses.get(9512)?.result?.index === 2, `#61: expected allow_search=false Enter to submit index 2, got ${JSON.stringify(rpcResponses.get(9512))}`);

    // C) '/' -> type 'i' -> ArrowDown to Third -> Tab keeps Third selected -> '/' -> 'Sec' -> Escape exits filter -> 'w' triggers index 1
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
    await page.locator('.dialog-content:not([data-closed])').waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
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
    assert(activeAfterTab.id === "select-opt-2" && activeAfterTab.sel?.includes("Third"), `#61: Tab reset selection -> ${JSON.stringify(activeAfterTab)}`);
    await page.keyboard.press("/");
    await page.keyboard.press("Backspace");
    await page.keyboard.type("Sec");
    await page.keyboard.press("Escape");
    await page.waitForTimeout(30);
    await page.keyboard.press("w");
    await page.locator('.dialog-content:not([data-closed])').waitFor({ state: "hidden", timeout: scaleTimeout(5_000) });
    assert(
      rpcResponses.get(9513)?.result?.index === 1 && rpcResponses.get(9513)?.result?.key === "w",
      `#61: expected Escape from filter + 'w' to return index 1 key 'w', got ${JSON.stringify(rpcResponses.get(9513))}`,
    );

    // D) Multi-select non-empty filter + Control+Space + Enter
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
    await page.locator('.dialog-content:not([data-closed])').waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
    await page.keyboard.type("Item 2");
    await page.keyboard.press("Control+ ");
    await page.keyboard.press("Enter");
    await page.locator('.dialog-content:not([data-closed])').waitFor({ state: "hidden", timeout: scaleTimeout(5_000) });
    assert(
      JSON.stringify(rpcResponses.get(9514)?.result?.selected_indices) === "[1]",
      `#61: expected multi Ctrl+Space to select [1], got ${JSON.stringify(rpcResponses.get(9514))}`,
    );

    // E) ui.select.update preserves DOM focus inside #select-options-list so 'w' / Enter still work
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
    await page.locator('.dialog-content:not([data-closed])').waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
    await page.keyboard.press("ArrowDown");
    await page.waitForTimeout(30);
    assert((await page.evaluate(() => document.activeElement?.id)) === "select-opt-1", "#61: expected focus on #select-opt-1 before update");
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
    await page.locator('.dialog-content:not([data-closed])').waitFor({ state: "hidden", timeout: scaleTimeout(5_000) });
    assert(
      rpcResponses.get(9515)?.result?.index === 2 && rpcResponses.get(9515)?.result?.key === "w",
      `#61: expected ui.select.update focus + 'w' to return index 2 key 'w', got ${JSON.stringify(rpcResponses.get(9515))}`,
    );

    // F) Empty tab via ']' in ui.select with allow_search=true & no plain keys keeps focus on #select-options-list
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
    await page.locator('.dialog-content:not([data-closed])').waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
    await page.keyboard.press("Tab");
    await page.waitForTimeout(30);
    assert((await page.evaluate(() => document.activeElement?.id)) === "select-opt-0", "#61: Tab must focus #select-opt-0");
    await page.keyboard.press("]");
    await page.waitForFunction(() => document.activeElement?.id === "select-options-list", null, { timeout: scaleTimeout(3_000) });
    await page.keyboard.press("]");
    await page.waitForFunction(() => document.activeElement?.id === "select-opt-0", null, { timeout: scaleTimeout(3_000) });
    await page.keyboard.press("Escape");
    await page.locator('.dialog-content:not([data-closed])').waitFor({ state: "hidden", timeout: scaleTimeout(5_000) });

    // G) Queued ui.select -> ui.confirm -> mcp.elicitation keeps focus inside .dialog-content (never BODY)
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
    await page.locator('.dialog-content:not([data-closed])').waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
    await page.keyboard.press("Enter");
    await page.waitForFunction(
      () => document.querySelector('.dialog-content:not([data-closed])')?.textContent?.includes("Queued Confirm?"),
      null,
      { timeout: scaleTimeout(5_000) },
    );
    await page.waitForFunction(
      () => Boolean(document.activeElement && document.activeElement !== document.body && document.activeElement.closest('.dialog-content:not([data-closed])')),
      null,
      { timeout: scaleTimeout(3_000) },
    );
    await page.keyboard.press("y");
    await page.waitForFunction(
      () => document.querySelector('.dialog-content:not([data-closed])')?.textContent?.includes("Queued Elicitation"),
      null,
      { timeout: scaleTimeout(5_000) },
    );
    assert(rpcResponses.get(9522)?.result?.confirmed === true, `#60: expected queued confirm resolved by 'y', got ${JSON.stringify(rpcResponses.get(9522))}`);
    await page.waitForFunction(
      () => Boolean(document.activeElement && document.activeElement !== document.body && document.activeElement.closest('.dialog-content:not([data-closed])')),
      null,
      { timeout: scaleTimeout(3_000) },
    );
    await page.keyboard.press("Escape");
    await page.locator('.dialog-content:not([data-closed])').waitFor({ state: "hidden", timeout: scaleTimeout(5_000) });
    assert(rpcResponses.get(9523)?.result?.action === "cancel", `#60: expected queued elicitation cancelled by Escape, got ${JSON.stringify(rpcResponses.get(9523))}`);

    // #63: ui.questions initial focus NOT on Skip & allow_skip=false blocks empty submit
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
    await page.locator('.dialog-content:not([data-closed])').waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
    const focusedText = await page.evaluate(() => document.activeElement?.textContent ?? "");
    assert(!focusedText.includes("Skip"), `#63: initial focus must not land on Skip, got: ${focusedText}`);
    await page.getByRole("button", { name: "Submit" }).click();
    await page.locator('[data-component="questions-error"][role="alert"]').waitFor({ state: "visible", timeout: scaleTimeout(3_000) });
    await page.keyboard.press("Escape");
    await page.locator('.dialog-content:not([data-closed])').waitFor({ state: "hidden", timeout: scaleTimeout(5_000) });

    // #87: ApprovalCard deny reason input submits on Enter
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

    console.log("[e2e:w2] Mocked dialogs/subagents W2 suite passed!");
  } finally {
    await browser.close();
    server.stop(true);
  }
}

await runRealMareW2Suite();
await runMockedW2DialogsAndSubagentsSuite();
console.log("[e2e:w2] ALL 22 W2 issues verified live in Chromium!");
