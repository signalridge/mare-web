import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright";
import { startMareWebHarness } from "./mare-harness";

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

const harness = await startMareWebHarness({ fauxScript, preset: "read-only" });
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
    () => document.body.innerText.includes("Connected") && document.body.innerText.includes("READ"),
    null,
    { timeout: 10_000 },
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
  await approvalCard.waitFor({ state: "visible", timeout: 10_000 });
  if (screenshotDir) {
    await page.screenshot({ path: join(screenshotDir, "01-approval-prompt.png") });
  }

  // 3. Approve once -> tool executes, turn completes with Shiki highlighted code block
  console.log("[e2e] 3. approving write tool...");
  await approvalCard.getByRole("button", { name: "Allow once" }).click();
  await page.locator('[data-component="code-block"]').waitFor({ state: "visible", timeout: 10_000 });
  await page.waitForFunction(
    () =>
      document.body.innerText.includes("Done! Created") &&
      document.body.innerText.includes("idle"),
    null,
    { timeout: 10_000 },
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
  if (screenshotDir) {
    await page.screenshot({ path: join(screenshotDir, "04-model-picker.png") });
  }
  await page.locator(".dialog-content button", { hasText: "✕" }).click();

  // 5. Create a new session in sidebar and switch back
  console.log("[e2e] 5. creating new session...");
  await page.getByRole("button", { name: "+ New" }).click();
  await page.waitForFunction(() => document.querySelectorAll(".session-item").length >= 2, null, {
    timeout: 10_000,
  });
  await page.locator(".session-item:not(.active)").first().click();
  await page.waitForFunction(() => document.body.innerText.includes("Done! Created"), null, {
    timeout: 10_000,
  });
  const bodyAfterSwitch = await page.evaluate(() => document.body.innerText);
  if (bodyAfterSwitch.includes("Available subagent models") || bodyAfterSwitch.includes("<system-reminder>")) {
    throw new Error("Expected context_disclosure message to stay hidden after session switch replay");
  }

  // 6. Rotate token -> server closes WS with 4001 -> UI shows Login required & mare web url hint
  console.log("[e2e] 6. rotating token...");
  const rotateRes = Bun.spawnSync(
    [harness.mareBin, "token", "rotate", "--accept-partial", "fs_host_protect"],
    { cwd: harness.wsDir, env: harness.env, stdout: "pipe", stderr: "pipe" },
  );
  if (rotateRes.exitCode !== 0) {
    throw new Error(`mare token rotate failed: ${rotateRes.stderr.toString()}`);
  }
  // Trigger a live WS frame so the server's WS pump detects token rotation immediately instead of waiting for ping interval
  await page.getByRole("button", { name: "+ New" }).click();
  await page.waitForFunction(
    () =>
      document.body.innerText.includes("Login required") &&
      document.body.innerText.includes("mare web url"),
    null,
    { timeout: 10_000 },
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
