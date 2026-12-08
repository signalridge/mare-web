import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Page, WebSocketRoute } from "@playwright/test";
import {
  expect,
  scaleTimeout,
  startMareWebHarness,
  test,
  waitForConnected,
  type MareTestHarness,
} from "./fixtures";

const screenshotDir = process.env.SCREENSHOT_DIR;
if (screenshotDir) {
  mkdirSync(screenshotDir, { recursive: true });
}

const fauxScript = [
  {
    reasoning: "Preparing file write for Turn 1.",
    text: "Turn 1: creating `resilience-1.txt` before reconnect test.",
    tool_calls: [
      {
        name: "write",
        arguments: { path: "resilience-1.txt", content: "before crash\n" },
      },
    ],
  },
  {
    text: "Done! Turn 1 completed cleanly.",
  },
  {
    reasoning: "Turn 2 starts a write tool call that pauses mid-turn for server kill test.",
    text: "Turn 2 in progress: requesting approval for `resilience-2.txt`.",
    tool_calls: [
      {
        name: "write",
        arguments: { path: "resilience-2.txt", content: "mid turn\n" },
      },
    ],
  },
  {
    text: "Turn 2 completed.",
  },
];

function attachFilteredErrors(
  page: Page,
  pageErrors: string[],
  consoleErrors: string[],
  allowNetworkConsoleErrors: () => boolean,
) {
  page.on("pageerror", (err) => pageErrors.push(err.message));
  page.on("console", (msg) => {
    if (msg.type() !== "error") return;
    const text = msg.text();
    if (
      allowNetworkConsoleErrors() &&
      (text.includes("WebSocket") ||
        text.includes("ERR_CONNECTION_REFUSED") ||
        text.includes("ERR_INTERNET_DISCONNECTED") ||
        text.includes("Failed to fetch") ||
        text.includes("status of 401"))
    ) {
      return;
    }
    consoleErrors.push(text);
  });
}

test.describe.serial("polish E2E suites", () => {
  let harness: MareTestHarness;
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];

  test.beforeAll(async () => {
    harness = await startMareWebHarness({ fauxScript, preset: "read-only" });
  });

  test.afterAll(() => {
    harness?.cleanup();
    expect(
      [...pageErrors, ...consoleErrors],
      `Browser errors: ${[...pageErrors, ...consoleErrors].join("; ")}`,
    ).toEqual([]);
  });

  test("1. disconnect resilience (server kill/restart + offline/online + mid-stream WS drop)", async ({
    browser,
  }) => {
    let expectingDisconnectErrors = false;
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    try {
      const page = await context.newPage();
      attachFilteredErrors(page, pageErrors, consoleErrors, () => expectingDisconnectErrors);

      await page.goto(`${harness.baseUrl}/ui/?token=${encodeURIComponent(harness.token)}`);
      await waitForConnected(page);
      await expect(page.locator("body")).toContainText("READ");

      // Turn 1: Complete and persist a full turn with approval
      const textarea = page.locator("textarea.composer-textarea");
      await textarea.fill("Turn 1 prompt before server crash");
      await textarea.press("Enter");
      const approvalCard = page.locator('[data-component="approval-card"]');
      await expect(approvalCard).toBeVisible({ timeout: scaleTimeout(10_000) });
      await approvalCard.getByRole("button", { name: "Allow once" }).click();
      await page.waitForFunction(
        () =>
          document.body.innerText.includes("Done! Turn 1 completed cleanly.") &&
          document.querySelector('[data-component="mare-app"]')?.getAttribute("data-busy") === "false",
        null,
        { timeout: scaleTimeout(10_000) },
      );

      // Turn 2: Trigger mid-turn active state (paused on approval), then SIGKILL mare
      await textarea.fill("Turn 2 prompt interrupted mid-turn");
      await textarea.press("Enter");
      await expect(approvalCard).toBeVisible({ timeout: scaleTimeout(10_000) });

      expectingDisconnectErrors = true;
      harness.stopServer();
      await expect(page.locator("body")).toContainText("Connection lost", {
        timeout: scaleTimeout(10_000),
      });
      if (screenshotDir) {
        await page.screenshot({ path: join(screenshotDir, "15-resilience-disconnected.png") });
      }

      await harness.restartServer();
      await page.waitForFunction(
        () =>
          document.querySelector('[data-component="mare-app"]')?.getAttribute("data-connection-state") ===
            "connected" || document.body.innerText.includes("Login required"),
        null,
        { timeout: scaleTimeout(15_000) },
      );
      const needsReauth = await page.evaluate(() => document.body.innerText.includes("Login required"));
      if (needsReauth) {
        await page.goto(`${harness.baseUrl}/ui/?token=${encodeURIComponent(harness.token)}`);
      }
      await waitForConnected(page, { requireLiveSync: true });

      const hasTurn1Already = await page.evaluate(() =>
        document.body.innerText.includes("Done! Turn 1 completed cleanly."),
      );
      if (!hasTurn1Already) {
        await page.locator(".session-item:not(.active)").first().click();
      }
      await waitForConnected(page);
      await expect(page.locator("body")).toContainText("Done! Turn 1 completed cleanly.", {
        timeout: scaleTimeout(15_000),
      });
      expectingDisconnectErrors = false;

      // Browser offline -> offline probe -> restore online -> auto-reconnects without replay
      expectingDisconnectErrors = true;
      await context.setOffline(true);
      await page.evaluate(() => window.dispatchEvent(new Event("offline")));
      await page.waitForFunction(
        () =>
          document.querySelector('[data-component="mare-app"]')?.getAttribute("data-connection-state") !==
            "connected" && document.body.innerText.includes("Connection lost"),
        null,
        { timeout: scaleTimeout(10_000) },
      );
      if (!(await textarea.isDisabled())) {
        await textarea.fill("Offline write should never replay");
        await textarea.press("Enter");
      }
      await context.setOffline(false);
      await page.evaluate(() => window.dispatchEvent(new Event("online")));
      await waitForConnected(page);
      await expect(page.locator("body")).toContainText("Done! Turn 1 completed cleanly.", {
        timeout: scaleTimeout(15_000),
      });
      expectingDisconnectErrors = false;

      await page.waitForTimeout(300);

      const counts = await page.evaluate(() => {
        const timelineEl =
          document.querySelector<HTMLElement>(".timeline-wrapper") ?? document.body;
        const text = timelineEl.innerText;
        const bodyText = document.body.innerText;
        const countSubstr = (src: string, s: string) => src.split(s).length - 1;
        return {
          turn1Prompt: countSubstr(text, "Turn 1 prompt before server crash"),
          turn1Done: countSubstr(text, "Done! Turn 1 completed cleanly."),
          offlineReplay: countSubstr(bodyText, "Offline write should never replay"),
        };
      });
      expect(counts.turn1Prompt).toBe(1);
      expect(counts.turn1Done).toBe(1);
      expect(counts.offlineReplay).toBe(0);

      if (screenshotDir) {
        await page.screenshot({ path: join(screenshotDir, "16-resilience-recovered.png") });
      }
    } finally {
      await context.close();
    }

    // 1b. Mid-stream WebSocket drop (1006) -> automatic reconnect without page reload -> replay without duplicates
    let expectingStreamDropErrors = true;
    const streamCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    try {
      const streamPage = await streamCtx.newPage();
      attachFilteredErrors(streamPage, pageErrors, consoleErrors, () => expectingStreamDropErrors);

      let wsConnCount = 0;
      let promptCallsAfterDrop = 0;
      await streamPage.routeWebSocket("**/rpc", (ws) => {
        wsConnCount += 1;
        const connIndex = wsConnCount;
        ws.onMessage((raw) => {
          const msg = JSON.parse(typeof raw === "string" ? raw : raw.toString()) as {
            id?: number | string;
            method?: string;
          };
          if (msg.id == null || !msg.method) return;
          const reply = (result: unknown) =>
            ws.send(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }));

          if (msg.method === "initialize") {
            reply({
              protocol_version: "3.0",
              server: { name: "mare-resilience", version: "1.0.0" },
              capabilities: {
                methods: [
                  "session.list",
                  "session.list_items",
                  "events.subscribe",
                  "permissions.get",
                  "permissions.list",
                  "llm.list_models",
                  "commands.list",
                  "ui.list_markdown_presenters",
                  "agent.prompt",
                ],
                callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true },
              },
              session: {
                session_id: "res-stream",
                session_epoch: connIndex === 1 ? "ep-1" : "ep-2",
                cwd: "/workspace/res",
                loaded: true,
                status: "idle",
                created_at_ms: 1000,
                updated_at_ms: 2000,
              },
            });
          } else if (msg.method === "session.list") {
            reply({
              data: [
                {
                  session_id: "res-stream",
                  name: "Mid-stream Drop",
                  cwd: "/workspace/res",
                  loaded: true,
                  status: "idle",
                  created_at_ms: 1000,
                  updated_at_ms: 2000,
                },
              ],
            });
          } else if (msg.method === "session.list_items") {
            if (connIndex === 1) {
              reply({
                data: [
                  {
                    item_id: "u-0",
                    type: "user_message",
                    message: { role: "user", content: [{ type: "text", text: "Stream me a response" }] },
                  },
                ],
              });
              setTimeout(() => {
                ws.send(
                  JSON.stringify({
                    jsonrpc: "2.0",
                    method: "event",
                    params: {
                      type: "item/started",
                      session_id: "res-stream",
                      session_epoch: "ep-1",
                      seq: 1,
                      data: {
                        item_id: "a-0",
                        item: { item_id: "a-0", type: "assistant_message" },
                      },
                    },
                  }),
                );
                ws.send(
                  JSON.stringify({
                    jsonrpc: "2.0",
                    method: "event",
                    params: {
                      type: "item/delta",
                      session_id: "res-stream",
                      session_epoch: "ep-1",
                      seq: 2,
                      data: {
                        item_id: "a-0",
                        kind: "text",
                        delta: "First half before drop.",
                        offset: 0,
                      },
                    },
                  }),
                );
                setTimeout(() => {
                  ws.close({ code: 1006, reason: "simulated mid-stream drop" });
                }, 60);
              }, 50);
            } else {
              reply({
                data: [
                  {
                    item_id: "u-0",
                    type: "user_message",
                    message: { role: "user", content: [{ type: "text", text: "Stream me a response" }] },
                  },
                  {
                    item_id: "a-0",
                    type: "assistant_message",
                    status: "completed",
                    message: {
                      role: "assistant",
                      content: [{ type: "text", text: "First half before drop. Second half after reconnect." }],
                    },
                  },
                ],
              });
            }
          } else if (msg.method === "events.subscribe") {
            reply({ mode: "live", session_epoch: connIndex === 1 ? "ep-1" : "ep-2", seq: 0 });
          } else if (msg.method === "permissions.get") {
            reply({ preset: "auto", label: "AUTO", partial: false, rules: [], grants: {}, policy_revision: 1 });
          } else if (msg.method === "agent.prompt") {
            promptCallsAfterDrop += 1;
            reply({});
          } else if (
            msg.method === "permissions.list" ||
            msg.method === "llm.list_models" ||
            msg.method === "commands.list" ||
            msg.method === "ui.list_markdown_presenters"
          ) {
            reply({ data: [] });
          } else {
            reply({});
          }
        });
      });

      await streamPage.goto(`${harness.baseUrl}/ui/?token=${encodeURIComponent(harness.token)}`);
      await waitForConnected(streamPage);
      await expect(streamPage.locator("body")).toContainText(
        "First half before drop. Second half after reconnect.",
        { timeout: scaleTimeout(15_000) },
      );
      expectingStreamDropErrors = false;
      const dedupCheck = await streamPage.evaluate(() => {
        const timelineEl =
          document.querySelector<HTMLElement>(".timeline-wrapper") ?? document.body;
        const text = timelineEl.innerText;
        return {
          firstHalfCount: text.split("First half before drop.").length - 1,
          secondHalfCount: text.split("Second half after reconnect.").length - 1,
          userCount: text.split("Stream me a response").length - 1,
        };
      });
      expect(wsConnCount).toBeGreaterThanOrEqual(2);
      expect(dedupCheck.firstHalfCount).toBe(1);
      expect(dedupCheck.secondHalfCount).toBe(1);
      expect(dedupCheck.userCount).toBe(1);
      expect(promptCallsAfterDrop).toBe(0);
    } finally {
      await streamCtx.close();
    }
  });

  test("2. 1000-turn replay, streaming deltas, and virtualized scroll benchmark", async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    try {
      const page = await context.newPage();
      attachFilteredErrors(page, pageErrors, consoleErrors, () => false);

      const items: Array<Record<string, unknown>> = [];
      for (let i = 0; i < 1000; i++) {
        items.push({
          item_id: `u-${i}`,
          entry_id: `eu-${i}`,
          type: "user_message",
          message: {
            role: "user",
            content: [{ type: "text", text: `Turn ${i}: inspect module ${i % 20}` }],
          },
        });
        const content: Array<Record<string, unknown>> = [
          {
            type: "text",
            text:
              i % 10 === 0 || i === 999
                ? `Reply ${i}: updated handler.\n\n\`\`\`typescript\nexport const step_${i} = (x: number): number => x + ${i};\n\`\`\``
                : `Reply ${i}: verified step ${i} cleanly.`,
          },
        ];
        if (i % 5 === 0 || i === 999) {
          content.push({
            type: "tool_call",
            id: `tc-${i}`,
            name: "read",
            arguments: { path: `src/mod-${i}.ts` },
            result: `// mod ${i}\nexport const ok = true;`,
          });
        }
        items.push({
          item_id: `a-${i}`,
          entry_id: `ea-${i}`,
          type: "assistant_message",
          status: "completed",
          message: { role: "assistant", content },
        });
      }

      let wsHandle: WebSocketRoute | null = null;
      await page.routeWebSocket("**/rpc", (ws) => {
        wsHandle = ws;
        ws.onMessage((raw) => {
          const msg = JSON.parse(typeof raw === "string" ? raw : raw.toString()) as {
            id?: number | string;
            method?: string;
          };
          if (msg.id == null || !msg.method) return;
          const reply = (result: unknown) =>
            ws.send(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }));

          if (msg.method === "initialize") {
            reply({
              protocol_version: "3.0",
              server: { name: "mare-perf", version: "1.0.0" },
              capabilities: {
                methods: [
                  "session.list",
                  "session.list_items",
                  "session.load",
                  "events.subscribe",
                  "permissions.get",
                  "permissions.list",
                  "llm.list_models",
                  "commands.list",
                  "ui.list_markdown_presenters",
                ],
                callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true },
              },
              session: {
                session_id: "perf-1000",
                session_epoch: "ep-1000",
                cwd: "/workspace/perf",
                loaded: true,
                status: "idle",
                created_at_ms: 1000,
                updated_at_ms: 2000,
              },
            });
          } else if (msg.method === "session.list") {
            reply({
              data: [
                {
                  session_id: "perf-1000",
                  name: "1000-Turn Benchmark",
                  cwd: "/workspace/perf",
                  loaded: true,
                  status: "idle",
                  created_at_ms: 1000,
                  updated_at_ms: 2000,
                },
              ],
            });
          } else if (msg.method === "session.list_items") {
            reply({ data: items });
          } else if (msg.method === "events.subscribe") {
            reply({ mode: "live", session_epoch: "ep-1000", seq: 0 });
          } else if (msg.method === "permissions.get") {
            reply({ preset: "auto", label: "AUTO", partial: false, rules: [], grants: {}, policy_revision: 1 });
          } else if (
            msg.method === "permissions.list" ||
            msg.method === "llm.list_models" ||
            msg.method === "commands.list" ||
            msg.method === "ui.list_markdown_presenters"
          ) {
            reply({ data: [] });
          } else {
            reply({});
          }
        });
      });

      await page.goto(`${harness.baseUrl}/ui/?token=${encodeURIComponent(harness.token)}`);
      await page.waitForSelector('[data-component="mare-app"]');
      await page.waitForFunction(
        () => document.body.innerText.includes("Turn 999") && document.querySelectorAll(".entry-row").length > 0,
        null,
        { timeout: scaleTimeout(20_000) },
      );

      const initialDomRows = await page.locator(".entry-row").count();
      expect(initialDomRows).toBeLessThan(60);

      expect(wsHandle).not.toBeNull();
      const ws = wsHandle!;
      ws.send(
        JSON.stringify({
          jsonrpc: "2.0",
          method: "event",
          params: {
            type: "item/started",
            session_id: "perf-1000",
            session_epoch: "ep-1000",
            seq: 1,
            data: { item_id: "a-1000", item: { item_id: "a-1000", type: "assistant_message" } },
          },
        }),
      );
      let byteOffset = 0;
      let fullStreamed = "";
      for (let c = 0; c < 200; c++) {
        const chunk = c === 199 ? " [stream-chunk-199]" : ` w${c}`;
        fullStreamed += chunk;
        ws.send(
          JSON.stringify({
            jsonrpc: "2.0",
            method: "event",
            params: {
              type: "item/delta",
              session_id: "perf-1000",
              session_epoch: "ep-1000",
              seq: 2 + c,
              data: { item_id: "a-1000", kind: "text", delta: chunk, offset: byteOffset },
            },
          }),
        );
        byteOffset += Buffer.byteLength(chunk, "utf8");
      }
      ws.send(
        JSON.stringify({
          jsonrpc: "2.0",
          method: "event",
          params: {
            type: "item/completed",
            session_id: "perf-1000",
            session_epoch: "ep-1000",
            seq: 202,
            data: {
              item_id: "a-1000",
              status: "completed",
              item: {
                item_id: "a-1000",
                type: "assistant_message",
                status: "completed",
                message: { role: "assistant", content: [{ type: "text", text: fullStreamed }] },
              },
            },
          },
        }),
      );

      await expect(page.locator("body")).toContainText("[stream-chunk-199]", {
        timeout: scaleTimeout(10_000),
      });

      const domRowsAfterScroll = await page.evaluate(async () => {
        const el = document.querySelector(".timeline-scroll") as HTMLElement | null;
        if (!el) throw new Error("Missing .timeline-scroll");
        const maxScroll = Math.max(1, el.scrollHeight - el.clientHeight);
        for (const frac of [0, 0.25, 0.5, 0.75, 0.99, 0.5, 1.0]) {
          el.scrollTop = Math.round(maxScroll * frac);
          await new Promise<void>((r) => requestAnimationFrame(() => r()));
        }
        return document.querySelectorAll(".entry-row").length;
      });
      expect(domRowsAfterScroll).toBeLessThan(60);

      await page.evaluate(() => {
        const el = document.querySelector(".timeline-scroll") as HTMLElement | null;
        if (el) el.scrollTop = el.scrollHeight;
      });
      await page.waitForTimeout(150);
      if (screenshotDir) {
        await page.screenshot({ path: join(screenshotDir, "17-long-session-1000-turns.png") });
      }
    } finally {
      await context.close();
    }
  });

  test("3. desktop keyboard shortcuts, Command Palette, focus & ARIA landmarks", async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    try {
      const page = await context.newPage();
      attachFilteredErrors(page, pageErrors, consoleErrors, () => false);

      await page.goto(`${harness.baseUrl}/ui/?token=${encodeURIComponent(harness.token)}`);
      await waitForConnected(page);
      await expect(page.locator("body")).toContainText("READ");

      const ariaCheck = await page.evaluate(() => ({
        hasSkipLink: Boolean(document.querySelector('a.skip-link[href="#main-timeline"]')),
        hasMain: Boolean(document.querySelector("main#main-timeline")),
        hasLogRole: Boolean(document.querySelector('.timeline-scroll[role="log"]')),
        hasStatusLive: Boolean(document.querySelector('[aria-live="polite"]')),
      }));
      expect(ariaCheck.hasSkipLink).toBe(true);
      expect(ariaCheck.hasMain).toBe(true);
      expect(ariaCheck.hasLogRole).toBe(true);
      expect(ariaCheck.hasStatusLive).toBe(true);

      if (!(await page.evaluate(() => document.body.innerText.includes("Done! Turn 1 completed cleanly.")))) {
        const otherSession = page.locator(".session-item:not(.active)").first();
        if ((await otherSession.count()) > 0) {
          await otherSession.click();
        }
      }
      const reasoningTrigger = page.locator('[data-component="reasoning-block"] button.collapsible-trigger').first();
      const toolTrigger = page.locator('[data-component="tool-card"] button.collapsible-trigger').first();
      await expect(reasoningTrigger).toBeVisible({ timeout: scaleTimeout(10_000) });
      await expect(reasoningTrigger).toHaveAttribute("aria-expanded", "false");
      await expect(toolTrigger).toHaveAttribute("aria-expanded", "false");

      await page.keyboard.press("Control+o");
      await expect(reasoningTrigger).toHaveAttribute("aria-expanded", "true", {
        timeout: scaleTimeout(5_000),
      });
      await expect(toolTrigger).toHaveAttribute("aria-expanded", "true", {
        timeout: scaleTimeout(5_000),
      });
      await page.keyboard.press("Control+o");
      await expect(reasoningTrigger).toHaveAttribute("aria-expanded", "false", {
        timeout: scaleTimeout(5_000),
      });

      const textarea = page.locator("textarea.composer-textarea");
      await textarea.focus();
      await page.keyboard.press("?");
      const palette = page.locator('[data-component="command-palette"][role="dialog"][aria-modal="true"]');
      await expect(textarea).toHaveValue("?");
      await expect(palette).toHaveCount(0);
      await textarea.fill("");
      await page.locator('[data-component="mare-app"] header button').first().focus();
      await page.keyboard.press("?");
      await expect(palette).toBeVisible({ timeout: scaleTimeout(5_000) });
      await page.keyboard.press("Escape");
      await expect(palette).toBeHidden({ timeout: scaleTimeout(5_000) });
      await textarea.focus();

      await page.keyboard.press("Control+k");
      await expect(palette).toBeVisible({ timeout: scaleTimeout(5_000) });
      await page.keyboard.type("model");
      await page.waitForTimeout(100);
      if (screenshotDir) {
        await page.screenshot({ path: join(screenshotDir, "20-command-palette.png") });
      }
      await page.keyboard.press("Enter");
      await expect(page.locator(".dialog-content")).toBeVisible({ timeout: scaleTimeout(5_000) });
      await page.keyboard.press("Escape");
      await expect(page.locator(".dialog-content")).toBeHidden({ timeout: scaleTimeout(5_000) });

      await page.keyboard.press("Alt+p");
      await expect(page.locator(".dialog-content")).toBeVisible({ timeout: scaleTimeout(5_000) });
      await page.keyboard.press("Escape");
      await expect(page.locator(".dialog-content")).toBeHidden({ timeout: scaleTimeout(5_000) });
    } finally {
      await context.close();
    }
  });

  test("4. narrow/mobile 390x844 layout & touch interactions", async ({ browser }) => {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
    });
    try {
      const page = await context.newPage();
      attachFilteredErrors(page, pageErrors, consoleErrors, () => false);

      await page.goto(`${harness.baseUrl}/ui/?token=${encodeURIComponent(harness.token)}`);
      await waitForConnected(page);
      await page.waitForFunction(
        () =>
          document.querySelector('[data-component="mare-app"]')?.getAttribute("data-busy") === "false" &&
          document.querySelectorAll(".session-item").length >= 1,
        null,
        { timeout: scaleTimeout(10_000) },
      );

      const sidebar = page.locator("#sessions-sidebar");
      await expect(sidebar).toHaveAttribute("aria-hidden", "true");

      const mobileLayout = await page.evaluate(() => {
        const docOverflow = document.documentElement.scrollWidth > window.innerWidth;
        const composer = document.querySelector("textarea.composer-textarea") as HTMLElement | null;
        const composerFontPx = composer ? parseFloat(getComputedStyle(composer).fontSize) : 0;
        const toggleBtn = document.querySelector('button[aria-controls="sessions-sidebar"]') as HTMLElement | null;
        const cmdBtn = document.querySelector('button[aria-label="Open command palette"]') as HTMLElement | null;
        const sendBtn = document.querySelector(".composer-toolbar-right button.btn-primary") as HTMLElement | null;
        return {
          docOverflow,
          composerFontPx,
          toggleHeight: toggleBtn?.getBoundingClientRect().height ?? 0,
          cmdHeight: cmdBtn?.getBoundingClientRect().height ?? 0,
          sendHeight: sendBtn?.getBoundingClientRect().height ?? 0,
        };
      });

      expect(mobileLayout.docOverflow).toBe(false);
      expect(mobileLayout.composerFontPx).toBeGreaterThanOrEqual(16);
      expect(mobileLayout.toggleHeight).toBeGreaterThanOrEqual(44);
      expect(mobileLayout.cmdHeight).toBeGreaterThanOrEqual(44);
      expect(mobileLayout.sendHeight).toBeGreaterThanOrEqual(44);

      await page.locator('button[aria-controls="sessions-sidebar"]').tap();
      await expect(page.locator('[data-component="sidebar-backdrop"]')).toBeVisible({
        timeout: scaleTimeout(5_000),
      });
      await expect(sidebar).toHaveAttribute("aria-hidden", "false");

      const drawerMetrics = await page.evaluate(() => {
        const sessionRow = document.querySelector(".session-item") as HTMLElement | null;
        const actions = document.querySelector(".session-item-actions") as HTMLElement | null;
        return {
          rowHeight: sessionRow?.getBoundingClientRect().height ?? 0,
          actionsOpacity: actions ? parseFloat(getComputedStyle(actions).opacity) : 0,
        };
      });
      expect(drawerMetrics.rowHeight).toBeGreaterThanOrEqual(44);
      expect(drawerMetrics.actionsOpacity).toBe(1);

      if (screenshotDir) {
        await page.screenshot({ path: join(screenshotDir, "18-mobile-drawer.png") });
      }

      const hasOtherSession = await page.evaluate(
        () => document.querySelectorAll(".session-item:not(.active)").length > 0,
      );
      if (hasOtherSession) {
        await page.locator(".session-item:not(.active) button.session-item-select").first().dispatchEvent("click");
      } else {
        await page.locator('[data-component="sidebar-backdrop"]').tap({ position: { x: 340, y: 400 } });
      }
      await expect(page.locator('[data-component="sidebar-backdrop"]')).toBeHidden({
        timeout: scaleTimeout(5_000),
      });
      await expect(sidebar).toHaveAttribute("aria-hidden", "true");

      await page.locator('button[aria-controls="sessions-sidebar"]').tap();
      await expect(page.locator('[data-component="sidebar-backdrop"]')).toBeVisible({
        timeout: scaleTimeout(5_000),
      });
      await page.locator('[data-component="sidebar-backdrop"]').tap({ position: { x: 340, y: 400 } });
      await expect(page.locator('[data-component="sidebar-backdrop"]')).toBeHidden({
        timeout: scaleTimeout(5_000),
      });
      const focusedControls = await page.evaluate(() => document.activeElement?.getAttribute("aria-controls"));
      expect(focusedControls).toBe("sessions-sidebar");

      await expect(page.locator("body")).toContainText("Turn 1", {
        timeout: scaleTimeout(10_000),
      });
      if (screenshotDir) {
        await page.screenshot({ path: join(screenshotDir, "19-mobile-chat.png") });
      }
    } finally {
      await context.close();
    }
  });
});
