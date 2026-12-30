import type { Page } from "@playwright/test";
import WebSocket from "ws";
import {
  attachBrowserErrorCollector,
  expect,
  startMockWebUiServer,
  test,
  waitForConnected,
  withMareHarness,
} from "./fixtures";

type Item = { item_id: string; entry_id: string; type: string; message: unknown };
type ItemPage = { data: Item[]; next_cursor?: string };

/** `n` one-line turns whose replies have different heights. */
function turns(n: number): Item[] {
  return Array.from({ length: n * 2 }, (_, i) => {
    const turn = Math.floor(i / 2);
    const isUser = i % 2 === 0;
    const text = isUser
      ? `Question ${turn}.`
      : [`Answer ${turn}.`, ...Array.from({ length: (turn * 7) % 11 }, (_, l) => `Paragraph ${l}`)].join("\n\n");
    const id = `${isUser ? "u" : "a"}${turn}`;
    return {
      item_id: id,
      entry_id: id,
      type: isUser ? "user_message" : "assistant_message",
      message: {
        role: isUser ? "user" : "assistant",
        ...(isUser ? {} : { stop_reason: "end_turn" }),
        content: [{ type: "text", text }],
      },
    };
  });
}

/** Serves `items` newest first; `onOlder` answers every read that carries a cursor. */
async function startHistoryServer(items: Item[], onOlder: (reply: () => void, fail: () => void) => void) {
  const newestFirst = items.slice().reverse();
  const reads: Array<{ limit: number; cursor?: string }> = [];
  const pageOf = (p: { limit: number; cursor?: string }): ItemPage => {
    const from = p.cursor ? newestFirst.findIndex((it) => it.item_id === p.cursor) + 1 : 0;
    const data = newestFirst.slice(from, from + p.limit);
    return { data, ...(from + data.length < items.length ? { next_cursor: data.at(-1)!.item_id } : {}) };
  };
  const server = await startMockWebUiServer({
    onWsMessage: (ws, msg) => {
      if (!msg.method || msg.id === undefined) return;
      const send = (body: object) => ws.send(JSON.stringify({ jsonrpc: "2.0", id: msg.id, ...body }));
      const reply = (result: unknown) => send({ result });
      if (msg.method === "initialize") {
        reply({
          protocol_version: "3.3",
          server: { name: "mare", version: "1.4.0" },
          capabilities: {
            methods: ["session.list", "session.list_items", "ui.attach", "events.subscribe"],
            callbacks: { callbacks: true, ui: true, approvals: true, elicitation: true },
          },
          session: { session_id: "s-long", session_epoch: "ep1", name: "Long session", cwd: "/repo", loaded: true },
        });
      } else if (msg.method === "session.list") {
        reply({ data: [{ session_id: "s-long", name: "Long session", cwd: "/repo", loaded: true }], next_cursor: null });
      } else if (msg.method === "events.subscribe") {
        reply({ mode: "live", session_epoch: "ep1", seq: 1 });
      } else if (msg.method === "session.list_items") {
        reads.push({ limit: msg.params.limit, cursor: msg.params.cursor });
        if (!msg.params.cursor) return reply(pageOf(msg.params));
        onOlder(
          () => reply(pageOf(msg.params)),
          () => send({ error: { code: -32000, message: "read failed", data: { code: "storage_failed" } } }),
        );
      } else if (msg.method === "ui.attach") {
        reply({
          session_id: "s-long",
          session_epoch: "ep1",
          responder: true,
          takeover: [],
          snapshot: { widgets: [], statuses: [], overlays: [] },
        });
      } else {
        reply({ data: [] });
      }
    },
  });
  return { server, reads };
}

/** Top of the row that holds `text`, relative to the viewport. */
const rowTop = (page: Page, text: string) =>
  page
    .locator(".entry-row", { hasText: text })
    .first()
    .evaluate((el) => el.getBoundingClientRect().top);

test("scrolling up loads an earlier page, keeps the rows in place, and retries a failed read", async ({ page }) => {
  let settle: { reply: () => void; fail: () => void } | null = null;
  const { server, reads } = await startHistoryServer(turns(200), (reply, fail) => {
    settle = { reply, fail };
  });
  const errors = attachBrowserErrorCollector(page);
  const sentinel = page.locator('[data-component="older-history"]');
  const scroller = page.locator(".timeline-scroll");
  try {
    await page.goto(`${server.baseUrl}/ui/`);
    await waitForConnected(page, { requireLiveSync: true });
    await expect(page.getByText("Question 199.")).toBeVisible();
    await page.waitForTimeout(300);
    expect(reads).toEqual([{ limit: 50, cursor: undefined }]);

    await scroller.evaluate((el) => {
      el.scrollTop = 0;
    });
    await expect(sentinel).toHaveText("Loading earlier messages…");
    await expect.poll(() => settle !== null).toBe(true);
    settle!.fail();
    settle = null;
    await expect(sentinel).toContainText("Couldn't load earlier messages");
    await page.waitForTimeout(200);
    expect(reads.length).toBe(2);

    await sentinel.getByRole("button", { name: "Retry" }).click();
    await expect.poll(() => settle !== null).toBe(true);
    // The reader is a little below the top when the page arrives.
    await scroller.evaluate((el) => {
      el.scrollTop = 60;
    });
    await page.waitForTimeout(200);
    const before = await rowTop(page, "Answer 175.");
    settle!.reply();
    settle = null;
    await expect(page.locator(".entry-row", { hasText: "Question 174." })).toBeAttached();
    await page.waitForTimeout(300);
    expect(Math.abs((await rowTop(page, "Answer 175.")) - before)).toBeLessThanOrEqual(2);
    expect(reads.map((r) => [r.limit, r.cursor])).toEqual([
      [50, undefined],
      [200, "u175"],
      [200, "u175"],
    ]);
    errors.assertNone();
  } finally {
    await server.close();
  }
});

test("an earlier page that arrives during the scroll keeps the top row in place", async ({ page }) => {
  // The page is much taller than the loaded rows, so the kept offset is past the old scroll range.
  const { server } = await startHistoryServer(turns(400), (reply) => reply());
  try {
    await page.goto(`${server.baseUrl}/ui/`);
    await waitForConnected(page, { requireLiveSync: true });
    await expect(page.getByText("Question 399.")).toBeVisible();
    const before = await page.locator(".timeline-scroll").evaluate(async (el) => {
      el.scrollTop = 0;
      // The rows of the new position are drawn by the scroll event, before this frame's callbacks.
      await new Promise((resolve) => requestAnimationFrame(resolve));
      const top = [...el.querySelectorAll(".entry-row")].find((row) => row.textContent?.includes("Question 375."));
      return top?.getBoundingClientRect().top;
    });
    await expect(page.locator(".entry-row", { hasText: "Question 374." })).toBeAttached();
    await page.waitForTimeout(400);
    expect(before).toBeDefined();
    await expect(page.locator(".entry-row", { hasText: "Question 375." })).toBeInViewport();
    expect(Math.abs((await rowTop(page, "Question 375.")) - before!)).toBeLessThanOrEqual(2);
  } finally {
    await server.close();
  }
});

test("rows that stay on screen keep their heights when a short earlier page arrives", async ({ page }) => {
  // Only 6 items are left, so the rows on screen before and after share indexes.
  const { server, reads } = await startHistoryServer(turns(28), (reply) => reply());
  const scroller = page.locator(".timeline-scroll");
  try {
    await page.goto(`${server.baseUrl}/ui/`);
    await waitForConnected(page, { requireLiveSync: true });
    await expect(page.getByText("Question 27.")).toBeVisible();
    await scroller.evaluate((el) => {
      el.scrollTop = 0;
    });
    await expect(page.locator(".entry-row", { hasText: "Question 2." })).toBeAttached();
    await page.waitForTimeout(400);
    expect(reads.length).toBe(2);
    const gaps = await scroller.evaluate((el) => {
      const rows = [...el.querySelectorAll(".entry-row")]
        .map((row) => row.getBoundingClientRect())
        .sort((a, b) => a.top - b.top);
      return rows.slice(1).map((row, i) => Math.round(row.top - rows[i]!.bottom));
    });
    expect(gaps.filter((gap) => Math.abs(gap) > 1)).toEqual([]);
  } finally {
    await server.close();
  }
});

for (const [when, delay] of [
  ["while the search still scrolls", 0],
  ["after the search has scrolled", 700],
] as const) {
  test(`search keeps its match when an earlier page arrives ${when}`, async ({ page }) => {
    const { server, reads } = await startHistoryServer(turns(400), (reply) => setTimeout(reply, delay));
    const count = page.locator('[data-component="search-match-count"]');
    const current = page.locator(".entry-row", { has: page.locator("mark.search-highlight-current") });
    try {
      await page.goto(`${server.baseUrl}/ui/`);
      await waitForConnected(page, { requireLiveSync: true });
      await expect(page.getByText("Question 399.")).toBeVisible();
      await page.keyboard.press("Control+f");
      await page.getByPlaceholder("Search messages, tools, or diffs…").fill("Question");
      // 25 questions are loaded; the jump to the first one loads 100 more before it.
      await expect(count).toHaveText("101 of 125");
      await page.waitForTimeout(700);
      await expect(current).toContainText("Question 375.");
      await expect(current).toBeInViewport();

      await page.getByRole("button", { name: "Next match" }).click();
      await expect(count).toHaveText("102 of 125");
      await expect(current).toContainText("Question 376.");
      await expect(current).toBeInViewport();
      expect(reads.length).toBe(2);
    } finally {
      await server.close();
    }
  });
}

test("a window shorter than the viewport loads earlier pages until it is filled", async ({ page }) => {
  // Injected context is not shown, so the newest 50 items draw a single row.
  const hidden = Array.from({ length: 49 }, (_, i) => ({
    item_id: `h${i}`,
    entry_id: `h${i}`,
    type: "user_message",
    message: { role: "user", context_disclosure: true, content: [{ type: "text", text: "context" }] },
  }));
  const last = {
    item_id: "a-last",
    entry_id: "a-last",
    type: "assistant_message",
    message: { role: "assistant", stop_reason: "end_turn", content: [{ type: "text", text: "Latest answer." }] },
  };
  const { server, reads } = await startHistoryServer([...turns(200), ...hidden, last], (reply) => reply());
  try {
    await page.goto(`${server.baseUrl}/ui/`);
    await waitForConnected(page, { requireLiveSync: true });
    await expect(page.getByText("Question 199.")).toBeVisible();
    await expect(page.getByText("Latest answer.")).toBeVisible();
    await page.waitForTimeout(300);
    expect(reads.length).toBe(2);
  } finally {
    await server.close();
  }
});

test("real mare: prompt_history=memory keeps composer recall in memory and out of browser storage across live switches and two tabs", async ({
  context,
}) => {
  await withMareHarness({ set: ["prompt_history=memory"] }, async (harness) => {
    const authRes = await fetch(`${harness.baseUrl}/?token=${encodeURIComponent(harness.token)}`, {
      redirect: "manual",
    });
    const cookiePair = authRes.headers.get("set-cookie")!.split(";")[0]!;
    const page1 = await context.newPage();
    await page1.goto(`${harness.baseUrl}/?token=${encodeURIComponent(harness.token)}`);
    await waitForConnected(page1, { requireLiveSync: true });

    const ta1 = page1.locator("textarea#composer-input");
    const secret1 = "mem-only-startup-secret-42";
    await ta1.fill(secret1);
    await ta1.press("Enter");
    await expect(page1.locator(".entry-row", { hasText: secret1 }).first()).toBeVisible();

    await ta1.press("ArrowUp");
    await expect(ta1).toHaveValue(secret1);

    const dumpStorage = async (p: Page) =>
      p.evaluate(() => ({
        local: Object.entries(localStorage),
        session: Object.entries(sessionStorage),
      }));

    const s1 = await dumpStorage(page1);
    expect(JSON.stringify(s1)).not.toContain(secret1);

    // Reload: in-memory history is gone.
    await page1.reload();
    await waitForConnected(page1, { requireLiveSync: true });
    await ta1.press("ArrowUp");
    await expect(ta1).toHaveValue("");

    // Open a second tab and switch prompt_history save -> memory live over RPC.
    const page2 = await context.newPage();
    await page2.goto(`${harness.baseUrl}/ui/`);
    await waitForConnected(page2, { requireLiveSync: true });

    const ws = new WebSocket(`ws://127.0.0.1:${harness.port}/rpc`, { headers: { Cookie: cookiePair } });
    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", reject);
    });
    let rpcId = 1;
    const call = (method: string, params?: unknown) =>
      new Promise<any>((resolve, reject) => {
        const id = rpcId++;
        const onMsg = (raw: WebSocket.RawData) => {
          const msg = JSON.parse(raw.toString());
          if (msg.id === id) {
            ws.off("message", onMsg);
            if (msg.error) reject(new Error(JSON.stringify(msg.error)));
            else resolve(msg.result);
          }
        };
        ws.on("message", onMsg);
        ws.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
      });
    try {
      await call("initialize", { protocol_version: "3.0", client: { name: "e2e-history", version: "0.1.0" }, capabilities: {} });
      const list = await call("session.list", {});
      const sid = list.data[0].session_id;

      await call("options.set", { session_id: sid, values: { prompt_history: "save" } });
      await page1.waitForTimeout(200);
      const savedWord = "live-switch-saved-entry";
      await ta1.fill(savedWord);
      await ta1.press("Enter");
      await expect(page1.locator(".entry-row", { hasText: savedWord }).first()).toBeVisible();
      await expect.poll(async () => JSON.stringify(await dumpStorage(page1))).toContain(savedWord);

      await call("options.set", { session_id: sid, values: { prompt_history: "memory" } });
      await page1.waitForTimeout(200);
      const secret2 = "live-switch-tab2-secret-99";
      const ta2 = page2.locator("textarea#composer-input");
      await ta2.fill(secret2);
      await ta2.press("Enter");
      await expect(page2.locator(".entry-row", { hasText: secret2 }).first()).toBeVisible();
      await ta2.press("ArrowUp");
      await expect(ta2).toHaveValue(secret2);

      const s2 = await dumpStorage(page2);
      expect(JSON.stringify(s2)).not.toContain(secret2);
    } finally {
      ws.close();
      await page1.close();
      await page2.close();
    }
  });
});
