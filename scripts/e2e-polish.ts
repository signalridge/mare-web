import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { chromium, type BrowserContext } from "playwright";
import { scaleTimeout, startMareWebHarness } from "./mare-harness";

const screenshotDir = process.env.SCREENSHOT_DIR;
if (screenshotDir) {
  mkdirSync(screenshotDir, { recursive: true });
}

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) {
    throw new Error(`Assertion failed: ${msg}`);
  }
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

function attachErrorListeners(
  contextPage: import("playwright").Page,
  pageErrors: string[],
  consoleErrors: string[],
  allowNetworkConsoleErrors: () => boolean,
) {
  contextPage.on("pageerror", (err) => pageErrors.push(err.message));
  contextPage.on("console", (msg) => {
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

async function runResilienceTest(
  browser: import("playwright").Browser,
  harness: Awaited<ReturnType<typeof startMareWebHarness>>,
  pageErrors: string[],
  consoleErrors: string[],
) {
  console.log("[e2e:polish] 1. testing disconnect resilience (server kill/restart + offline/online)...");
  let expectingDisconnectErrors = false;
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  attachErrorListeners(page, pageErrors, consoleErrors, () => expectingDisconnectErrors);

  await page.goto(`${harness.baseUrl}/ui/?token=${encodeURIComponent(harness.token)}`);
  await page.waitForSelector('[data-component="mare-app"]');
  await page.waitForFunction(
    () =>
      document.querySelector('[data-component="mare-app"]')?.getAttribute("data-connection-state") ===
        "connected" && document.body.innerText.includes("READ"),
    null,
    { timeout: scaleTimeout(10_000) },
  );

  // Turn 1: Complete and persist a full turn with approval
  const textarea = page.locator("textarea.composer-textarea");
  await textarea.fill("Turn 1 prompt before server crash");
  await textarea.press("Enter");
  const approvalCard = page.locator('[data-component="approval-card"]');
  await approvalCard.waitFor({ state: "visible", timeout: scaleTimeout(10_000) });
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
  await approvalCard.waitFor({ state: "visible", timeout: scaleTimeout(10_000) });

  expectingDisconnectErrors = true;
  harness.stopServer();
  await page.waitForFunction(
    () => document.body.innerText.includes("Connection lost"),
    null,
    { timeout: scaleTimeout(10_000) },
  );
  if (screenshotDir) {
    await page.screenshot({ path: join(screenshotDir, "15-resilience-disconnected.png") });
  }

  // Restart mare on same port/stateDir/wsDir.
  // Because mare's in-memory session cookies reset on process restart, the client transitions cleanly to auth_required
  // (`Login required`); re-authenticating via `?token=` restores the persisted session without duplicating Turn 1.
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
    await page.waitForSelector('[data-component="mare-app"]');
  }
  await page.waitForFunction(
    () => {
      const app = document.querySelector('[data-component="mare-app"]');
      return (
        app?.getAttribute("data-connection-state") === "connected" &&
        app?.getAttribute("data-sync-state") === "live"
      );
    },
    null,
    {
      timeout: scaleTimeout(15_000),
    },
  );
  // On process restart, mare may open a fresh boot session while keeping Turn 1's session persisted on disk;
  // switch back to the persisted session if Turn 1 is not already displayed in the active session.
  const hasTurn1Already = await page.evaluate(() =>
    document.body.innerText.includes("Done! Turn 1 completed cleanly."),
  );
  if (!hasTurn1Already) {
    await page.locator(".session-item:not(.active)").first().click();
  }
  await page.waitForFunction(
    () =>
      document.querySelector('[data-component="mare-app"]')?.getAttribute("data-connection-state") ===
        "connected" && document.body.innerText.includes("Done! Turn 1 completed cleanly."),
    null,
    { timeout: scaleTimeout(15_000) },
  );
  expectingDisconnectErrors = false;

  // Browser offline -> wait for loopback probe to exit connected state -> verify write is blocked -> restore online -> auto-reconnects without reload & no replay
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
  // Wait for browser offline/online automatic reconnect to keep the active persisted session
  await page.waitForFunction(
    () =>
      document.querySelector('[data-component="mare-app"]')?.getAttribute("data-connection-state") ===
        "connected" && document.body.innerText.includes("Done! Turn 1 completed cleanly."),
    null,
    { timeout: scaleTimeout(15_000) },
  );
  expectingDisconnectErrors = false;

  // Wait briefly to confirm nothing delayed replays onto the timeline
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
  assert(counts.turn1Prompt === 1, `Expected Turn 1 prompt count === 1 after reconnect, got ${counts.turn1Prompt}`);
  assert(counts.turn1Done === 1, `Expected Turn 1 reply count === 1 after reconnect, got ${counts.turn1Done}`);
  assert(counts.offlineReplay === 0, `Expected offline write never replayed, got count=${counts.offlineReplay}`);

  if (screenshotDir) {
    await page.screenshot({ path: join(screenshotDir, "16-resilience-recovered.png") });
  }
  await context.close();

  // Mid-stream WebSocket drop (1006) -> automatic reconnect without page reload -> replay without duplicates
  console.log("[e2e:polish] 1b. testing mid-stream WebSocket drop & auto-reconnect deduplication...");
  expectingDisconnectErrors = true;
  const streamCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const streamPage = await streamCtx.newPage();
  attachErrorListeners(streamPage, pageErrors, consoleErrors, () => expectingDisconnectErrors);

  let wsConnCount = 0;
  let promptCallsAfterDrop = 0;
  await streamPage.routeWebSocket("**/rpc", (ws) => {
    wsConnCount += 1;
    const connIndex = wsConnCount;
    ws.onMessage((raw) => {
      const msg = JSON.parse(typeof raw === "string" ? raw : raw.toString()) as {
        id?: number | string;
        method?: string;
        params?: Record<string, unknown>;
      };
      if (msg.id == null || !msg.method) return;
      const reply = (result: unknown) =>
        ws.send(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }));

      if (msg.method === "initialize") {
        reply({
          protocol_version: "3.0",
          server: { name: "mare-resilience", version: "1.0.0" },
          capabilities: {
            methods: ["session.list", "session.list_items", "events.subscribe", "permissions.get", "permissions.list", "llm.list_models", "commands.list", "ui.list_markdown_presenters", "agent.prompt"],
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
          data: [{ session_id: "res-stream", name: "Mid-stream Drop", cwd: "/workspace/res", loaded: true, status: "idle", created_at_ms: 1000, updated_at_ms: 2000 }],
        });
      } else if (msg.method === "session.list_items") {
        if (connIndex === 1) {
          reply({
            data: [
              { item_id: "u-0", type: "user_message", message: { role: "user", content: [{ type: "text", text: "Stream me a response" }] } },
            ],
          });
          setTimeout(() => {
            ws.send(JSON.stringify({
              jsonrpc: "2.0",
              method: "event",
              params: { type: "item/started", session_id: "res-stream", session_epoch: "ep-1", seq: 1, data: { item_id: "a-0", item: { item_id: "a-0", type: "assistant_message" } } },
            }));
            ws.send(JSON.stringify({
              jsonrpc: "2.0",
              method: "event",
              params: { type: "item/delta", session_id: "res-stream", session_epoch: "ep-1", seq: 2, data: { item_id: "a-0", kind: "text", delta: "First half before drop.", offset: 0 } },
            }));
            setTimeout(() => {
              ws.close({ code: 1006, reason: "simulated mid-stream drop" });
            }, 60);
          }, 50);
        } else {
          reply({
            data: [
              { item_id: "u-0", type: "user_message", message: { role: "user", content: [{ type: "text", text: "Stream me a response" }] } },
              { item_id: "a-0", type: "assistant_message", status: "completed", message: { role: "assistant", content: [{ type: "text", text: "First half before drop. Second half after reconnect." }] } },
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
  await streamPage.waitForFunction(
    () =>
      document.querySelector('[data-component="mare-app"]')?.getAttribute("data-connection-state") ===
        "connected" &&
      document.body.innerText.includes("First half before drop. Second half after reconnect."),
    null,
    { timeout: scaleTimeout(15_000) },
  );
  expectingDisconnectErrors = false;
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
  assert(wsConnCount >= 2, `Expected automatic reconnect (>=2 connections), got ${wsConnCount}`);
  assert(dedupCheck.firstHalfCount === 1, `Expected 1 occurrence of first half after reconnect replay, got ${dedupCheck.firstHalfCount}`);
  assert(dedupCheck.secondHalfCount === 1, `Expected 1 occurrence of second half, got ${dedupCheck.secondHalfCount}`);
  assert(dedupCheck.userCount === 1, `Expected 1 user prompt, got ${dedupCheck.userCount}`);
  assert(promptCallsAfterDrop === 0, `Expected 0 auto-replayed agent.prompt calls, got ${promptCallsAfterDrop}`);
  await streamCtx.close();
}

async function runPerformance1000TurnsBenchmark(
  browser: import("playwright").Browser,
  harness: Awaited<ReturnType<typeof startMareWebHarness>>,
  pageErrors: string[],
  consoleErrors: string[],
) {
  console.log("[e2e:polish] 2. running 1000-turn replay & scroll benchmark...");
  const context: BrowserContext = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  attachErrorListeners(page, pageErrors, consoleErrors, () => false);

  // Build 1000 synthetic turns (2000 items) with markdown code blocks & completed tool calls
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

  let wsHandle: import("playwright").WebSocketRoute | null = null;
  let replayStartMs = 0;

  await page.routeWebSocket("**/rpc", (ws) => {
    wsHandle = ws;
    ws.onMessage((raw) => {
      const msg = JSON.parse(typeof raw === "string" ? raw : raw.toString()) as {
        id?: number | string;
        method?: string;
        params?: Record<string, unknown>;
      };
      if (msg.id == null || !msg.method) return;
      const reply = (result: unknown) =>
        ws.send(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }));

      if (msg.method === "initialize") {
        replayStartMs = performance.now();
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
  const replayElapsedMs = Math.round((performance.now() - replayStartMs) * 10) / 10;

  const initialDomRows = await page.locator(".entry-row").count();
  assert(initialDomRows < 60, `Expected virtualized .entry-row count < 60 for 2000 entries, got ${initialDomRows}`);

  // Stream 200 live item/delta chunks onto turn 1001 and measure completion time
  const streamStart = performance.now();
  assert(wsHandle, "Missing intercepted WebSocket handle");
  wsHandle.send(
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
    wsHandle.send(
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
  wsHandle.send(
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

  await page.waitForFunction(
    () => document.body.innerText.includes("[stream-chunk-199]"),
    null,
    { timeout: scaleTimeout(10_000) },
  );
  const delta200Ms = Math.round((performance.now() - streamStart) * 10) / 10;

  // Measure stepped scroll across 1000 turns via requestAnimationFrame deltas
  const scrollMetrics = await page.evaluate(async () => {
    const el = document.querySelector(".timeline-scroll") as HTMLElement | null;
    if (!el) throw new Error("Missing .timeline-scroll");
    const maxScroll = Math.max(1, el.scrollHeight - el.clientHeight);
    const fractions = [0, 0.25, 0.5, 0.75, 0.99, 0.5, 1.0];
    const deltas: number[] = [];

    for (const frac of fractions) {
      el.scrollTop = Math.round(maxScroll * frac);
      for (let f = 0; f < 4; f++) {
        const t0 = performance.now();
        await new Promise<void>((r) => requestAnimationFrame(() => r()));
        deltas.push(performance.now() - t0);
      }
    }
    const sorted = [...deltas].sort((a, b) => a - b);
    const avg = deltas.reduce((a, b) => a + b, 0) / deltas.length;
    const p95 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0;
    return {
      avgFrameMs: Math.round(avg * 10) / 10,
      p95FrameMs: Math.round(p95 * 10) / 10,
      maxFrameMs: Math.round((sorted[sorted.length - 1] ?? 0) * 10) / 10,
      domRowsAfterScroll: document.querySelectorAll(".entry-row").length,
      totalNodes: document.getElementsByTagName("*").length,
      scrollHeight: el.scrollHeight,
    };
  });

  const cdp = await context.newCDPSession(page);
  await cdp.send("Performance.enable");
  const perfMetrics = await cdp.send("Performance.getMetrics");
  const getMetric = (name: string) => perfMetrics.metrics.find((m) => m.name === name)?.value ?? 0;
  const jsHeapUsedMb = Math.round((getMetric("JSHeapUsedSize") / (1024 * 1024)) * 10) / 10;
  const cdpNodes = Math.round(getMetric("Nodes"));

  assert(
    scrollMetrics.domRowsAfterScroll < 60,
    `Expected bounded .entry-row count after scroll, got ${scrollMetrics.domRowsAfterScroll}`,
  );

  // Scroll to the tail (Turn 999 with code block & tool card + completed Turn 1000) for screenshot
  await page.evaluate(() => {
    const el = document.querySelector(".timeline-scroll") as HTMLElement | null;
    if (el) el.scrollTop = el.scrollHeight;
  });
  await page.waitForTimeout(150);
  if (screenshotDir) {
    await page.screenshot({ path: join(screenshotDir, "17-long-session-1000-turns.png") });
  }

  console.log(
    "[e2e:polish] 1000-turn benchmark metrics:",
    JSON.stringify({
      entries: items.length,
      turns: 1000,
      replayElapsedMs,
      initialDomRows,
      delta200Ms,
      ...scrollMetrics,
      jsHeapUsedMb,
      cdpNodes,
    }),
  );

  await context.close();
}

async function runDesktopKeyboardAriaTest(
  browser: import("playwright").Browser,
  harness: Awaited<ReturnType<typeof startMareWebHarness>>,
  pageErrors: string[],
  consoleErrors: string[],
) {
  console.log("[e2e:polish] 3. testing desktop keyboard shortcuts, Command Palette, focus & ARIA...");
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  attachErrorListeners(page, pageErrors, consoleErrors, () => false);

  await page.goto(`${harness.baseUrl}/ui/?token=${encodeURIComponent(harness.token)}`);
  await page.waitForSelector('[data-component="mare-app"]');
  await page.waitForFunction(
    () =>
      document.querySelector('[data-component="mare-app"]')?.getAttribute("data-connection-state") ===
        "connected" && document.body.innerText.includes("READ"),
    null,
    { timeout: scaleTimeout(10_000) },
  );

  // Check landmarks & ARIA attributes
  const ariaCheck = await page.evaluate(() => ({
    hasSkipLink: Boolean(document.querySelector('a.skip-link[href="#main-timeline"]')),
    hasMain: Boolean(document.querySelector("main#main-timeline")),
    hasLogRole: Boolean(document.querySelector('.timeline-scroll[role="log"]')),
    hasStatusLive: Boolean(document.querySelector('[aria-live="polite"]')),
  }));
  assert(ariaCheck.hasSkipLink, "Expected .skip-link -> #main-timeline");
  assert(ariaCheck.hasMain, "Expected main#main-timeline landmark");
  assert(ariaCheck.hasLogRole, 'Expected .timeline-scroll[role="log"]');
  assert(ariaCheck.hasStatusLive, 'Expected [aria-live="polite"] status region');

  // Switch to the persisted session containing Turn 1 (or submit if none) so reasoning & tool cards are visible
  if (!(await page.evaluate(() => document.body.innerText.includes("Done! Turn 1 completed cleanly.")))) {
    const otherSession = page.locator(".session-item:not(.active)").first();
    if ((await otherSession.count()) > 0) {
      await otherSession.click();
    }
  }
  const reasoningTrigger = page.locator('[data-component="reasoning-block"] button.collapsible-trigger').first();
  const toolTrigger = page.locator('[data-component="tool-card"] button.collapsible-trigger').first();
  await reasoningTrigger.waitFor({ state: "visible", timeout: scaleTimeout(10_000) });
  assert((await reasoningTrigger.getAttribute("aria-expanded")) === "false", "Reasoning starts collapsed");
  assert((await toolTrigger.getAttribute("aria-expanded")) === "false", "Tool card starts collapsed");

  await page.keyboard.press("Control+o");
  await page.waitForFunction(
    () =>
      document
        .querySelector('[data-component="reasoning-block"] button.collapsible-trigger')
        ?.getAttribute("aria-expanded") === "true" &&
      document
        .querySelector('[data-component="tool-card"] button.collapsible-trigger')
        ?.getAttribute("aria-expanded") === "true",
    null,
    { timeout: scaleTimeout(5_000) },
  );
  await page.keyboard.press("Control+o");
  await page.waitForFunction(
    () =>
      document
        .querySelector('[data-component="reasoning-block"] button.collapsible-trigger')
        ?.getAttribute("aria-expanded") === "false",
    null,
    { timeout: scaleTimeout(5_000) },
  );

  // #52: '?' on empty focused composer inserts literal '?' rather than hijacking focus to Command Palette;
  // outside text inputs, '?' opens Command Palette cleanly.
  const textarea = page.locator("textarea.composer-textarea");
  await textarea.focus();
  await page.keyboard.press("?");
  const palette = page.locator('[data-component="command-palette"][role="dialog"][aria-modal="true"]');
  assert((await textarea.inputValue()) === "?", "Expected '?' on focused composer to insert literal '?' (#52)");
  assert((await palette.count()) === 0, "Expected '?' inside focused composer not to open Command Palette (#52)");
  await textarea.fill("");
  await page.locator('[data-component="mare-app"] header button').first().focus();
  await page.keyboard.press("?");
  await palette.waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
  await page.keyboard.press("Escape");
  await palette.waitFor({ state: "hidden", timeout: scaleTimeout(5_000) });
  await textarea.focus();

  // Ctrl+K opens Command Palette, filter "model", screenshot, press Enter -> Model picker opens
  await page.keyboard.press("Control+k");
  await palette.waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
  await page.keyboard.type("model");
  await page.waitForTimeout(100);
  if (screenshotDir) {
    await page.screenshot({ path: join(screenshotDir, "20-command-palette.png") });
  }
  await page.keyboard.press("Enter");
  await page.locator(".dialog-content").waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
  await page.keyboard.press("Escape");
  await page.locator(".dialog-content").waitFor({ state: "hidden", timeout: scaleTimeout(5_000) });

  // Alt+P TUI shortcut opens Model picker directly
  await page.keyboard.press("Alt+p");
  await page.locator(".dialog-content").waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
  await page.keyboard.press("Escape");
  await page.locator(".dialog-content").waitFor({ state: "hidden", timeout: scaleTimeout(5_000) });

  await context.close();
}

async function runMobileTouchTest(
  browser: import("playwright").Browser,
  harness: Awaited<ReturnType<typeof startMareWebHarness>>,
  pageErrors: string[],
  consoleErrors: string[],
) {
  console.log("[e2e:polish] 4. testing narrow/mobile 390x844 layout & touch interactions...");
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  const page = await context.newPage();
  attachErrorListeners(page, pageErrors, consoleErrors, () => false);

  await page.goto(`${harness.baseUrl}/ui/?token=${encodeURIComponent(harness.token)}`);
  await page.waitForSelector('[data-component="mare-app"]');
  await page.waitForFunction(
    () =>
      document.querySelector('[data-component="mare-app"]')?.getAttribute("data-connection-state") ===
        "connected" &&
      document.querySelector('[data-component="mare-app"]')?.getAttribute("data-busy") === "false" &&
      document.querySelectorAll(".session-item").length >= 1,
    null,
    { timeout: scaleTimeout(10_000) },
  );

  const sidebar = page.locator("#sessions-sidebar");
  assert((await sidebar.getAttribute("aria-hidden")) === "true", "Sidebar must start closed on 390px viewport");

  const mobileLayout = await page.evaluate(() => {
    const docOverflow = document.documentElement.scrollWidth > window.innerWidth;
    const composer = document.querySelector("textarea.composer-textarea") as HTMLElement | null;
    const composerFontPx = composer ? parseFloat(getComputedStyle(composer).fontSize) : 0;
    const toggleBtn = document.querySelector('button[aria-controls="sessions-sidebar"]') as HTMLElement | null;
    const cmdBtn = document.querySelector('button[aria-label="Open command palette"]') as HTMLElement | null;
    const sendBtn = document.querySelector(".composer-toolbar-right button.btn-primary") as HTMLElement | null;
    return {
      docOverflow,
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
      composerFontPx,
      toggleHeight: toggleBtn?.getBoundingClientRect().height ?? 0,
      cmdHeight: cmdBtn?.getBoundingClientRect().height ?? 0,
      sendHeight: sendBtn?.getBoundingClientRect().height ?? 0,
    };
  });

  assert(!mobileLayout.docOverflow, `Unexpected horizontal overflow on 390px: ${mobileLayout.scrollWidth} > ${mobileLayout.innerWidth}`);
  assert(mobileLayout.composerFontPx >= 16, `Expected composer font-size >= 16px on mobile, got ${mobileLayout.composerFontPx}`);
  assert(mobileLayout.toggleHeight >= 44, `Expected toggle target >= 44px, got ${mobileLayout.toggleHeight}`);
  assert(mobileLayout.cmdHeight >= 44, `Expected palette button >= 44px, got ${mobileLayout.cmdHeight}`);
  assert(mobileLayout.sendHeight >= 44, `Expected send button >= 44px, got ${mobileLayout.sendHeight}`);

  // Tap hamburger button to open drawer, check visible action buttons (>=44px row, no hover needed), and switch to persisted session
  await page.locator('button[aria-controls="sessions-sidebar"]').tap();
  await page.locator('[data-component="sidebar-backdrop"]').waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
  assert((await sidebar.getAttribute("aria-hidden")) === "false", "Sidebar should be open after tap");

  const drawerMetrics = await page.evaluate(() => {
    const sessionRow = document.querySelector(".session-item") as HTMLElement | null;
    const actions = document.querySelector(".session-item-actions") as HTMLElement | null;
    return {
      rowHeight: sessionRow?.getBoundingClientRect().height ?? 0,
      actionsOpacity: actions ? parseFloat(getComputedStyle(actions).opacity) : 0,
    };
  });
  assert(drawerMetrics.rowHeight >= 44, `Expected session row >= 44px on touch, got ${drawerMetrics.rowHeight}`);
  assert(drawerMetrics.actionsOpacity === 1, `Expected session actions always visible on touch, got opacity=${drawerMetrics.actionsOpacity}`);

  if (screenshotDir) {
    await page.screenshot({ path: join(screenshotDir, "18-mobile-drawer.png") });
  }

  // Select persisted session if needed or close via backdrop tap and assert focus restores to hamburger toggle button
  const targetSessionId = await page.evaluate(() => {
    const items = Array.from(document.querySelectorAll(".session-item:not(.active)"));
    return items.length > 0 ? items[0]!.textContent?.trim().slice(0, 8) ?? "" : "";
  });
  if (targetSessionId) {
    await page.locator(".session-item:not(.active) button.session-item-select").first().dispatchEvent("click");
  } else {
    await page.locator('[data-component="sidebar-backdrop"]').tap({ position: { x: 340, y: 400 } });
  }
  await page.locator('[data-component="sidebar-backdrop"]').waitFor({ state: "hidden", timeout: scaleTimeout(5_000) });
  assert((await sidebar.getAttribute("aria-hidden")) === "true", "Sidebar should close on selection/backdrop tap");

  // Re-open and verify backdrop tap specifically closes and restores focus to hamburger button
  await page.locator('button[aria-controls="sessions-sidebar"]').tap();
  await page.locator('[data-component="sidebar-backdrop"]').waitFor({ state: "visible", timeout: scaleTimeout(5_000) });
  await page.locator('[data-component="sidebar-backdrop"]').tap({ position: { x: 340, y: 400 } });
  await page.locator('[data-component="sidebar-backdrop"]').waitFor({ state: "hidden", timeout: scaleTimeout(5_000) });
  const focusedControls = await page.evaluate(() => document.activeElement?.getAttribute("aria-controls"));
  assert(focusedControls === "sessions-sidebar", `Expected focus restored to sidebar toggle, got ${focusedControls}`);

  await page.waitForFunction(() => document.body.innerText.includes("Turn 1"), null, {
    timeout: scaleTimeout(10_000),
  });
  if (screenshotDir) {
    await page.screenshot({ path: join(screenshotDir, "19-mobile-chat.png") });
  }

  await context.close();
}

const harness = await startMareWebHarness({ fauxScript, preset: "read-only" });
const browser = await chromium.launch({ headless: true });

try {
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];

  await runResilienceTest(browser, harness, pageErrors, consoleErrors);
  await runPerformance1000TurnsBenchmark(browser, harness, pageErrors, consoleErrors);
  await runDesktopKeyboardAriaTest(browser, harness, pageErrors, consoleErrors);
  await runMobileTouchTest(browser, harness, pageErrors, consoleErrors);

  if (pageErrors.length > 0 || consoleErrors.length > 0) {
    throw new Error(`Browser errors: ${[...pageErrors, ...consoleErrors].join("; ")}`);
  }
  console.log("[e2e:polish] All 4 polish E2E suites passed cleanly.");
} finally {
  await browser.close();
  harness.cleanup();
}
