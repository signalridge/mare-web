import { startMareWebHarness } from "./mare-harness";

const harness = await startMareWebHarness();

try {
  console.log("[smoke] mare plugin sync ok");
  console.log(`[smoke] listener ready at ${harness.baseUrl}`);

  const unauthRes = await fetch(`${harness.baseUrl}/ui/`, { redirect: "manual" });
  if (unauthRes.status === 200) {
    throw new Error(`Expected unauthenticated /ui/ to be denied, got ${unauthRes.status}`);
  }

  const authRes = await fetch(`${harness.baseUrl}/?token=${encodeURIComponent(harness.token)}`, {
    redirect: "manual",
  });
  if (authRes.status !== 303) {
    throw new Error(`Expected 303 on /?token=..., got ${authRes.status}`);
  }
  const setCookie = authRes.headers.get("set-cookie");
  if (!setCookie) throw new Error("Missing set-cookie header after token exchange");
  const cookiePair = setCookie.split(";")[0]!;

  const uiRes = await fetch(`${harness.baseUrl}/ui/`, { headers: { Cookie: cookiePair } });
  if (uiRes.status !== 200) {
    throw new Error(`GET /ui/ failed with ${uiRes.status}`);
  }
  const html = await uiRes.text();
  if (!html.includes('<div id="root"></div>')) {
    throw new Error(`Unexpected /ui/ HTML: ${html.slice(0, 200)}`);
  }
  const assetMatch = html.match(/src="(\/ui\/assets\/[^"]+\.js)"/);
  if (!assetMatch?.[1]) {
    throw new Error("Could not find built script tag in /ui/ HTML");
  }
  const assetRes = await fetch(`${harness.baseUrl}${assetMatch[1]}`, {
    headers: { Cookie: cookiePair },
  });
  if (assetRes.status !== 200) {
    throw new Error(`GET ${assetMatch[1]} failed with ${assetRes.status}`);
  }
  console.log(`[smoke] /ui/ and ${assetMatch[1]} served cleanly via cookie auth`);

  const ws = new WebSocket(`ws://127.0.0.1:${harness.port}/rpc`, {
    headers: { Cookie: cookiePair },
  } as any);
  await new Promise<void>((resolve, reject) => {
    ws.onopen = () => resolve();
    ws.onerror = (e) => reject(e);
  });

  let rpcId = 1;
  const pending = new Map<number, { resolve: (v: any) => void; reject: (e: any) => void }>();
  const events: any[] = [];
  ws.onmessage = (ev) => {
    const msg = JSON.parse(String(ev.data));
    if (msg.id !== undefined && !msg.method) {
      const p = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) p?.reject(new Error(JSON.stringify(msg.error)));
      else p?.resolve(msg.result);
    } else {
      events.push(msg);
    }
  };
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
  if (init.protocol_version !== "3.0") {
    throw new Error(`Unexpected protocol_version: ${init.protocol_version}`);
  }

  const created = await call("session.create", { name: "smoke-session" });
  const sid = created.session_id;
  await call("events.subscribe", { session_id: sid, include: ["*"] });
  const promptRes = await call("agent.prompt", { session_id: sid, input: "hello mare web" });
  const waitRes = await call("agent.wait", { session_id: sid, turn_id: promptRes.turn_id });
  if (waitRes.status !== "completed" || !waitRes.text?.includes("hello mare web")) {
    throw new Error(`Unexpected faux/echo turn result: ${JSON.stringify(waitRes)}`);
  }

  const permEventsBefore = events.filter(
    (e) => e.method === "event" && e.params?.type === "permission/changed",
  ).length;
  await call("commands.run", { line: "/permission read-only" });
  await Bun.sleep(100);
  const permEventsAfter = events.filter(
    (e) => e.method === "event" && e.params?.type === "permission/changed",
  );
  if (permEventsAfter.length <= permEventsBefore) {
    throw new Error("Expected permission/changed event after /permission read-only");
  }

  const listRes = await call("session.list", {});
  if (!listRes.data.some((s: any) => s.session_id === sid)) {
    throw new Error("Created session missing from session.list");
  }

  ws.close();
  console.log(
    "[smoke] RPC 3.0 initialize -> session.create -> agent.prompt -> streaming -> /permission ok",
  );
} finally {
  harness.cleanup();
}
