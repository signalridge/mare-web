import WebSocket from "ws";
import { expect, scaleTimeout, test, withMareHarness } from "./fixtures";

test("mare web cookie auth, static UI serving, and RPC 3.x turn smoke", async () => {
  await withMareHarness(undefined, async (harness) => {
    const unauthRes = await fetch(`${harness.baseUrl}/ui/`, { redirect: "manual" });
    expect(unauthRes.status).not.toBe(200);

    const authRes = await fetch(`${harness.baseUrl}/?token=${encodeURIComponent(harness.token)}`, {
      redirect: "manual",
    });
    expect(authRes.status).toBe(303);
    const setCookie = authRes.headers.get("set-cookie");
    expect(setCookie).toBeTruthy();
    const cookiePair = setCookie!.split(";")[0]!;

    const uiRes = await fetch(`${harness.baseUrl}/ui/`, { headers: { Cookie: cookiePair } });
    expect(uiRes.status).toBe(200);
    const html = await uiRes.text();
    expect(html).toContain('<div id="root"></div>');

    const assetMatch = html.match(/src="(\/ui\/assets\/[^"]+\.js)"/);
    expect(assetMatch?.[1]).toBeTruthy();
    const assetRes = await fetch(`${harness.baseUrl}${assetMatch![1]}`, {
      headers: { Cookie: cookiePair },
    });
    expect(assetRes.status).toBe(200);

    const ws = new WebSocket(`ws://127.0.0.1:${harness.port}/rpc`, {
      headers: { Cookie: cookiePair },
    });
    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", reject);
    });

    try {
      let rpcId = 1;
      const pending = new Map<number, { resolve: (v: any) => void; reject: (e: any) => void }>();
      ws.on("message", (raw) => {
        const msg = JSON.parse(raw.toString());
        if (msg.id !== undefined && !msg.method) {
          const p = pending.get(msg.id);
          pending.delete(msg.id);
          if (msg.error) p?.reject(new Error(JSON.stringify(msg.error)));
          else p?.resolve(msg.result);
        }
      });
      const call = (method: string, params?: unknown) =>
        new Promise<any>((resolve, reject) => {
          const id = rpcId++;
          pending.set(id, { resolve, reject });
          ws.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
        });

      const init = await call("initialize", {
        protocol_version: "3.0",
        client: { name: "mare-web-smoke", version: "0.1.0" },
        capabilities: { ui: true, approvals: true, elicitation: true },
      });
      expect(typeof init.protocol_version).toBe("string");
      expect(init.protocol_version.startsWith("3.")).toBe(true);

      const created = await call("session.create", { name: "smoke-session" });
      const sid = created.session_id;
      await call("events.subscribe", { session_id: sid, include: ["*"] });
      const promptRes = await call("agent.prompt", { session_id: sid, input: "hello mare web" }).catch(
        (err) => {
          throw new Error(
            `faux/echo prompt failed (${err instanceof Error ? err.message : String(err)}); ensure MARE_BIN was built with --features faux`,
          );
        },
      );
      const waitRes = await call("agent.wait", {
        session_id: sid,
        turn_id: promptRes.turn_id,
        timeout_ms: scaleTimeout(10_000),
      });
      expect(waitRes.status).toBe("completed");
      expect(waitRes.text).toContain("hello mare web");

      const listPermRes = await call("permissions.list", { session_id: sid });
      expect(Array.isArray(listPermRes.data)).toBe(true);
      expect(listPermRes.data.some((p: any) => p.name === "read-only")).toBe(true);

      const setPermRes = await call("permissions.set", { session_id: sid, name: "read-only" });
      const getPermRes = await call("permissions.get", { session_id: sid });
      expect(setPermRes.preset).toBe("read-only");
      expect(getPermRes.preset).toBe("read-only");

      await call("commands.run", { line: "/help", session_id: sid });
      const listRes = await call("session.list", {});
      expect(listRes.data.some((s: any) => s.session_id === sid)).toBe(true);
    } finally {
      ws.close();
    }
  });
});
