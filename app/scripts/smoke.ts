import { mkdtempSync, cpSync, rmSync, mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const APP_DIR = resolve(import.meta.dir, "..");
const REPO_ROOT = resolve(APP_DIR, "..");
const DIST_INDEX = join(REPO_ROOT, "plugins/web/dist/index.html");
const DEFAULT_MARE_BIN = process.env.MARE_BIN || "mare";

if (!existsSync(DIST_INDEX)) {
  throw new Error(`Missing built UI at ${DIST_INDEX}; run 'bun run build' first.`);
}

const tmpBase = process.env.TMPDIR || tmpdir();
mkdirSync(tmpBase, { recursive: true });
const work = mkdtempSync(join(tmpBase, "mare-web-smoke-"));
const homeDir = join(work, "home");
const cfgDir = join(work, "config", "mare");
const stateDir = join(work, "state");
const dataDir = join(work, "data");
const pkgRepo = join(work, "pkg-repo");
const wsDir = join(work, "workspace");
mkdirSync(homeDir, { recursive: true });
mkdirSync(cfgDir, { recursive: true });
mkdirSync(stateDir, { recursive: true });
mkdirSync(dataDir, { recursive: true });
mkdirSync(wsDir, { recursive: true });

const env = {
  ...process.env,
  HOME: homeDir,
  XDG_CONFIG_HOME: join(work, "config"),
  XDG_STATE_HOME: stateDir,
  XDG_DATA_HOME: dataDir,
  TMPDIR: work,
};

function runGit(cwd: string, args: string[]) {
  const res = Bun.spawnSync(["env", "-u", "GIT_DIR", "-u", "GIT_WORK_TREE", "-u", "GIT_INDEX_FILE", "git", ...args], {
    cwd,
    env,
    stdout: "pipe",
    stderr: "pipe",
  });
  if (res.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${res.stderr.toString()}`);
  }
}

let mareProc: Bun.Subprocess | null = null;

try {
  // 1. Prepare a local git package copy with built plugins/web/dist committed on `release`
  mkdirSync(pkgRepo, { recursive: true });
  for (const rel of ["LICENSE", "mare-plugin.toml", "plugins"]) {
    cpSync(join(REPO_ROOT, rel), join(pkgRepo, rel), { recursive: true });
  }
  runGit(pkgRepo, ["init", "-b", "release"]);
  runGit(pkgRepo, ["config", "user.name", "smoke"]);
  runGit(pkgRepo, ["config", "user.email", "smoke@example.com"]);
  runGit(pkgRepo, ["add", "-f", "LICENSE", "mare-plugin.toml", "plugins"]);
  runGit(pkgRepo, ["commit", "-m", "smoke release build"]);

  // 2. Configure mare.plugins.add with file:// URL
  writeFileSync(
    join(cfgDir, "init.lua"),
    `mare.plugins.add {\n  { "file://${pkgRepo}", branch = "release" },\n}\n`,
  );

  // 3. Install via `mare plugin sync`
  const syncRes = Bun.spawnSync([DEFAULT_MARE_BIN, "plugin", "sync"], {
    cwd: wsDir,
    env,
    stdout: "pipe",
    stderr: "pipe",
  });
  if (syncRes.exitCode !== 0) {
    throw new Error(
      `mare plugin sync failed:\n${syncRes.stdout.toString()}\n${syncRes.stderr.toString()}`,
    );
  }
  console.log("[smoke] mare plugin sync ok");

  // 4. Start real `mare --web-listen`
  const port = 17440 + Math.floor(Math.random() * 500);
  const baseUrl = `http://127.0.0.1:${port}`;
  mareProc = Bun.spawn(
    [
      DEFAULT_MARE_BIN,
      "--web-listen",
      `127.0.0.1:${port}`,
      "-C",
      wsDir,
      "--set",
      "model=faux/echo",
      "--set",
      'webserver.accept_partial=["fs_host_protect"]',
    ],
    { cwd: wsDir, env, stdout: "pipe", stderr: "pipe", stdin: "ignore" },
  );

  const readyDeadline = Date.now() + 10_000;
  let ready = false;
  while (Date.now() < readyDeadline) {
    try {
      const r = await fetch(`${baseUrl}/readyz`);
      if (r.ok) {
        ready = true;
        break;
      }
    } catch {
      // Wait for listener bind
    }
    await Bun.sleep(50);
  }
  if (!ready) {
    throw new Error(`mare --web-listen timed out: ${await new Response(mareProc.stderr as ReadableStream).text()}`);
  }
  console.log(`[smoke] listener ready at ${baseUrl}`);

  // 5. Verify unauthenticated /ui/ is rejected
  const unauthRes = await fetch(`${baseUrl}/ui/`, { redirect: "manual" });
  if (unauthRes.status === 200) {
    throw new Error(`Expected unauthenticated /ui/ to be denied, got ${unauthRes.status}`);
  }

  // 6. Verify `mare web url` prints authenticated link, and exchange token for session cookie
  const urlRes = Bun.spawnSync([DEFAULT_MARE_BIN, "web", "url"], {
    cwd: wsDir,
    env,
    stdout: "pipe",
    stderr: "pipe",
  });
  if (urlRes.exitCode !== 0) {
    throw new Error(`mare web url failed: ${urlRes.stderr.toString()}`);
  }
  const printedUrl = urlRes.stdout.toString().trim().split(/\s+/).find((s) => s.startsWith("http"));
  const token =
    printedUrl && new URL(printedUrl).searchParams.get("token")
      ? new URL(printedUrl).searchParams.get("token")!
      : readFileSync(join(stateDir, "mare/host/token"), "utf8").trim();

  const authRes = await fetch(`${baseUrl}/?token=${encodeURIComponent(token)}`, {
    redirect: "manual",
  });
  if (authRes.status !== 303) {
    throw new Error(`Expected 303 on /?token=..., got ${authRes.status}`);
  }
  const setCookie = authRes.headers.get("set-cookie");
  if (!setCookie) throw new Error("Missing set-cookie header after token exchange");
  const cookiePair = setCookie.split(";")[0]!;

  // 7. Verify /ui/ and built JS asset are served with session cookie
  const uiRes = await fetch(`${baseUrl}/ui/`, { headers: { Cookie: cookiePair } });
  if (uiRes.status !== 200) {
    throw new Error(`GET /ui/ failed with ${uiRes.status}`);
  }
  const html = await uiRes.text();
  if (!html.includes('<div id="root"></div>')) {
    throw new Error(`Unexpected /ui/ HTML: ${html.slice(0, 200)}`);
  }
  const assetMatch = html.match(/src="(\/ui\/assets\/[^"]+\.js)"/);
  if (!assetMatch?.[1]) {
    throw new Error(`Could not find built script tag in /ui/ HTML`);
  }
  const assetRes = await fetch(`${baseUrl}${assetMatch[1]}`, {
    headers: { Cookie: cookiePair },
  });
  if (assetRes.status !== 200) {
    throw new Error(`GET ${assetMatch[1]} failed with ${assetRes.status}`);
  }
  console.log(`[smoke] /ui/ and ${assetMatch[1]} served cleanly via cookie auth`);

  // 8. Connect WebSocket /rpc with session cookie and exercise full MVP flow
  const ws = new WebSocket(`ws://127.0.0.1:${port}/rpc`, {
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

  const permEventsBefore = events.filter((e) => e.method === "event" && e.params?.type === "permission/changed").length;
  await call("commands.run", { line: "/permission read-only" });
  await Bun.sleep(100);
  const permEventsAfter = events.filter((e) => e.method === "event" && e.params?.type === "permission/changed");
  if (permEventsAfter.length <= permEventsBefore) {
    throw new Error("Expected permission/changed event after /permission read-only");
  }

  const listRes = await call("session.list", {});
  if (!listRes.data.some((s: any) => s.session_id === sid)) {
    throw new Error("Created session missing from session.list");
  }

  ws.close();
  console.log("[smoke] RPC 3.0 initialize -> session.create -> agent.prompt -> streaming -> /permission ok");
} finally {
  mareProc?.kill();
  rmSync(work, { recursive: true, force: true });
}
