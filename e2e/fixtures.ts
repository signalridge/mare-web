import { existsSync, readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { extname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test as base, expect, type Page } from "@playwright/test";
import { WebSocketServer, type WebSocket } from "ws";
import {
  DIST_INDEX,
  REPO_ROOT,
  scaleTimeout,
  startMareWebHarness,
  type MareTestHarness,
} from "../scripts/mare-harness";

export { REPO_ROOT, DIST_INDEX, expect, scaleTimeout, startMareWebHarness, delay };
export type { MareTestHarness };

export const DIST_DIR = resolve(REPO_ROOT, "plugins", "web-ui", "dist");

const MIME_MAP: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".svg": "image/svg+xml",
  ".png": "image/png",
};

export async function waitForConnected(page: Page, opts?: { requireLiveSync?: boolean }): Promise<void> {
  await page.locator('[data-component="mare-app"]').waitFor({
    state: "visible",
    timeout: scaleTimeout(15_000),
  });
  await page.waitForFunction(
    (requireSync) => {
      const app = document.querySelector('[data-component="mare-app"]');
      if (app?.getAttribute("data-connection-state") !== "connected") return false;
      if (requireSync) {
        return app.getAttribute("data-sync-state") === "live";
      }
      return true;
    },
    Boolean(opts?.requireLiveSync),
    { timeout: scaleTimeout(15_000) },
  );
}

export function attachBrowserErrorCollector(page: Page) {
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  page.on("pageerror", (err) => pageErrors.push(err.message));
  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
  });
  return {
    pageErrors,
    consoleErrors,
    assertNone() {
      expect(
        [...pageErrors, ...consoleErrors],
        `Unexpected browser errors: ${[...pageErrors, ...consoleErrors].join("; ")}`,
      ).toEqual([]);
    },
  };
}

export async function withMareHarness(
  opts: Parameters<typeof startMareWebHarness>[0],
  fn: (harness: MareTestHarness) => Promise<void>,
): Promise<void> {
  const harness = await startMareWebHarness(opts);
  try {
    await fn(harness);
  } finally {
    harness.cleanup();
  }
}

export interface MockWebUiServer {
  port: number;
  baseUrl: string;
  close: () => Promise<void>;
}

/**
 * Shared local static `dist/` + WebSocket `/rpc` server for browser E2E scenarios
 * exercising protocol edge cases or sandboxed iframe panels.
 */
export async function startMockWebUiServer(opts: {
  handleHttp?: (req: IncomingMessage, res: ServerResponse, url: URL) => boolean | Promise<boolean>;
  onWsOpen?: (ws: WebSocket) => void;
  onWsClose?: (ws: WebSocket) => void;
  onWsMessage: (ws: WebSocket, msg: any, raw: string) => void;
}): Promise<MockWebUiServer> {
  if (!existsSync(DIST_INDEX)) {
    throw new Error(`Missing built UI at ${DIST_INDEX}; run 'bun run build' first.`);
  }

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (opts.handleHttp) {
      const handled = await opts.handleHttp(req, res, url);
      if (handled) return;
    }

    if (url.pathname === "/ui" || url.pathname.startsWith("/ui/")) {
      const rel = url.pathname.replace(/^\/ui\/?/, "");
      const abs = rel ? resolve(DIST_DIR, rel) : DIST_INDEX;
      if (rel && abs.startsWith(DIST_DIR) && existsSync(abs)) {
        res.writeHead(200, {
          "content-type": MIME_MAP[extname(abs)] ?? "application/octet-stream",
          "x-content-type-options": "nosniff",
        });
        res.end(readFileSync(abs));
        return;
      }
      res.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
      });
      res.end(readFileSync(DIST_INDEX));
      return;
    }

    res.writeHead(404);
    res.end("Not found");
  });

  const wss = new WebSocketServer({ noServer: true });
  server.on("upgrade", (req, socket, head) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (url.pathname !== "/rpc") {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit("connection", ws, req);
    });
  });

  wss.on("connection", (ws) => {
    opts.onWsOpen?.(ws);
    ws.on("close", () => opts.onWsClose?.(ws));
    ws.on("message", (raw) => {
      const text = raw.toString();
      const msg = JSON.parse(text);
      opts.onWsMessage(ws, msg, text);
    });
  });

  await new Promise<void>((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(0, "127.0.0.1", () => resolveListen());
  });

  const addr = server.address();
  if (!addr || typeof addr === "string") {
    throw new Error("Mock server failed to bind TCP port");
  }

  return {
    port: addr.port,
    baseUrl: `http://127.0.0.1:${addr.port}`,
    close: () =>
      new Promise<void>((resolveClose) => {
        for (const client of wss.clients) {
          client.terminate();
        }
        wss.close(() => {
          server.close(() => resolveClose());
        });
      }),
  };
}

/** Chronological `session.list_items` data in the direction the request asks for. */
export function inListOrder<T>(msg: object, items: T[]): T[] {
  return (msg as { params?: { direction?: string } }).params?.direction === "desc" ? items.slice().reverse() : items;
}

export const test = base;
