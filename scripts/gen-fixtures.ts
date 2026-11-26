import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const REPO_ROOT = resolve(import.meta.dir, "..");
const FIXTURES_DIR = join(REPO_ROOT, "packages/node-renderer/fixtures");
const MARE_BIN = process.env.MARE_BIN || "mare";

function runGit(cwd: string, args: string[], env: Record<string, string | undefined>) {
  const res = Bun.spawnSync(
    ["env", "-u", "GIT_DIR", "-u", "GIT_WORK_TREE", "-u", "GIT_INDEX_FILE", "git", ...args],
    { cwd, env, stdout: "pipe", stderr: "pipe" },
  );
  if (res.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${res.stderr.toString()}`);
  }
}

const tmpBase = process.env.TMPDIR || tmpdir();
mkdirSync(tmpBase, { recursive: true });
const workDir = mkdtempSync(join(tmpBase, "mare-fixtures-"));
const homeDir = join(workDir, "home");
const cfgDir = join(workDir, "config", "mare");
const stateDir = join(workDir, "state");
const dataDir = join(workDir, "data");
const pkgDir = join(workDir, "fixture-pkg");
const wsDir = join(workDir, "workspace");

for (const d of [homeDir, cfgDir, stateDir, dataDir, join(pkgDir, "plugins/fixture-dumper"), wsDir]) {
  mkdirSync(d, { recursive: true });
}

const env: Record<string, string | undefined> = {
  ...process.env,
  HOME: homeDir,
  XDG_CONFIG_HOME: join(workDir, "config"),
  XDG_STATE_HOME: stateDir,
  XDG_DATA_HOME: dataDir,
  TMPDIR: workDir,
};

writeFileSync(
  join(pkgDir, "mare-plugin.toml"),
  `name = "fixture/dumper"\nversion = "0.1.0"\nrequires = ">=1.0.0"\n`,
);
writeFileSync(
  join(pkgDir, "plugins/fixture-dumper/mare-plugin.toml"),
  `name = "fixture-dumper"\nversion = "0.1.0"\ndescription = "Fixture generator"\ncategory = "tools"\nrequires = ">=1.0.0"\nlicense = "MIT"\n`,
);
writeFileSync(
  join(pkgDir, "plugins/fixture-dumper/init.lua"),
  `return {
  name = "fixture-dumper",
  inject = { "commands" },
  apply = function(ctx)
    local ui = mare.ui
    local png = mare.crypto.base64_decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==")
    ui.image_resolver("fixture-res", function() return png end)

    local cases = {
      text_string = "Plain text line with CJK 中文日本語",
      span_hl_link = ui.Span("Click docs", "MareAccent"):bold():italic():link("https://example.com/docs"),
      span_custom_colors = ui.Span("Styled span"):fg("#e2e8f0"):bg("#1e293b"):underline():strike(),
      line_wrapped_filled = ui.Line({
        ui.Span("[OK] "):hl("MareSuccess"),
        "Line item ",
        ui.Span("CJK宽度测试"):bold(),
      }):wrapped("  "):filled("MareSelected"),
      paragraph_cjk = ui.Paragraph(
        ui.Line({ "Paragraph wrapping with ", ui.Span("highlighted"):hl("MareWarning"), " and 中文测试文本。" }),
        "  "
      ),
      lines_checklist = ui.Lines({
        ui.Line({ ui.Span("Checklist"):bold() }),
        ui.Checklist({
          { text = "Completed task 完成", done = true },
          { text = "Active task 进行中", active = true },
          { text = "Pending task" },
        }),
      }),
      markdown = ui.Markdown("# Heading\\n\\nParagraph with **bold** and \`inline\`."),
      presented_markdown = ui.PresentedMarkdown(
        "Intro\\n\\n\`\`\`mermaid\\ngraph LR\\nA-->B\\n\`\`\`",
        { { start = 7, node = ui.Line({ ui.Span("Diagram rendered"):hl("MareSuccess") }) } }
      ),
      code = ui.Code("local x = 42\\nprint(x)", "lua"),
      diff_old_new = ui.Diff({ old = "line1\\nold\\n", new = "line1\\nnew\\n", path = "src/demo.ts" }),
      diff_unified = ui.Diff({
        unified = "--- a/src/a.rs\\n+++ b/src/a.rs\\n@@ -1,2 +1,2 @@\\n-let a = 1;\\n+let a = 2;\\n",
        path = "src/a.rs",
        lines = 2,
      }),
      indent = ui.Indent("▸ ", ui.Lines({ "First line", "Second line 中文" }), "  "),
      gap = ui.Lines({ "Above gap", ui.Gap(2), "Below gap" }),
      spinner = ui.Spinner("Loading workspace…"),
      frames = ui.Frames({ "⠋", "⠙", "⠹" }, 80, "●"),
      row = ui.Row({ ui.Span("Left"):bold(), ui.Span(" · 中間 · "), ui.Span("Right"):hl("MareMuted") }),
      clip = ui.Clip(ui.Lines({ "row 1", "row 2", "row 3", "row 4" }), 2, false),
      block = ui.Block(ui.Lines({ "Panel content", "Second row" }), {
        title = { ui.Span("Workflow"):hl("MareAccent") },
        footer = "1 of 2",
        border_style = "MareBorder",
        border = "rounded",
      }),
      list = ui.List({ ui.Line("Item 1"), ui.Line("项目 2"), ui.Line("Item 3") }, {
        selected = 2,
        focused = true,
        height = 4,
      }),
      split = ui.Split(
        ui.List({ ui.Line("Step A"), ui.Line("Step B") }, { selected = 1, focused = true, height = 4 }),
        ui.Block(ui.Markdown("Preview **markdown** detail"), { title = "Details" }),
        { ratio = 0.4, stack_below = 84 }
      ),
      image_data = ui.image({ bytes = png, max_rows = 4, max_cols = 8 }),
      image_resource_fallback = ui.image({
        resource = ui.image_resource("fixture-res", "sample/key", 16, 8),
        fallback = ui.Span("[diagram placeholder]"):hl("MareMuted"),
        max_rows = 8,
        max_cols = 40,
      }),
    }

    ctx.commands:register("dump-fixtures", {
      description = "Encode all ui_prelude node fixtures via ui.node_to_wire",
      run = function()
        local encoded = {}
        for k, v in pairs(cases) do
          encoded[k] = ui.node_to_wire(v)
        end
        return mare.json.encode(encoded)
      end,
    })
  end,
}
`,
);

runGit(pkgDir, ["init", "-b", "release"], env);
runGit(pkgDir, ["config", "user.name", "fixtures"], env);
runGit(pkgDir, ["config", "user.email", "fixtures@example.com"], env);
runGit(pkgDir, ["add", "-A"], env);
runGit(pkgDir, ["commit", "-m", "fixture dumper"], env);

writeFileSync(
  join(cfgDir, "init.lua"),
  `mare.plugins.add {\n  { "file://${pkgDir}", branch = "release" },\n}\n`,
);

const syncRes = Bun.spawnSync([MARE_BIN, "plugin", "sync"], { cwd: wsDir, env, stdout: "pipe", stderr: "pipe" });
if (syncRes.exitCode !== 0) {
  rmSync(workDir, { recursive: true, force: true });
  throw new Error(`plugin sync failed: ${syncRes.stderr.toString()}`);
}

const port = 17910;
const baseUrl = `http://127.0.0.1:${port}`;
const mareProc = Bun.spawn(
  [
    MARE_BIN,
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

try {
  const deadline = Date.now() + 10_000;
  let ready = false;
  while (Date.now() < deadline) {
    try {
      if ((await fetch(`${baseUrl}/readyz`)).ok) {
        ready = true;
        break;
      }
    } catch {}
    await Bun.sleep(50);
  }
  if (!ready) throw new Error("mare --web-listen timed out");

  const token = readFileSync(join(stateDir, "mare/host/token"), "utf8").trim();
  const authRes = await fetch(`${baseUrl}/?token=${encodeURIComponent(token)}`, { redirect: "manual" });
  const cookie = authRes.headers.get("set-cookie")!.split(";")[0]!;

  const ws = new WebSocket(`ws://127.0.0.1:${port}/rpc`, { headers: { Cookie: cookie } } as any);
  await new Promise<void>((res, rej) => {
    ws.onopen = () => res();
    ws.onerror = (e) => rej(e);
  });

  let nextId = 1;
  const pending = new Map<number, { res: (v: any) => void; rej: (e: any) => void }>();
  ws.onmessage = (ev) => {
    const msg = JSON.parse(String(ev.data));
    if (msg.id && pending.has(msg.id)) {
      const p = pending.get(msg.id)!;
      pending.delete(msg.id);
      if (msg.error) p.rej(new Error(`${msg.error.message} (${JSON.stringify(msg.error)})`));
      else p.res(msg.result);
    }
  };
  const call = (method: string, params: unknown) => {
    const id = nextId++;
    return new Promise<any>((res, rej) => {
      pending.set(id, { res, rej });
      ws.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
    });
  };

  await call("initialize", {
    protocol_version: "3.0",
    client: { name: "fixture-gen", version: "0.1.0" },
    capabilities: { ui: true, approvals: false, elicitation: false },
  });
  await call("session.create", {});

  const cmdRes = await call("commands.run", { line: "/dump-fixtures" });
  const parsedNodes = typeof cmdRes.result === "string" ? JSON.parse(cmdRes.result) : cmdRes.result;
  mkdirSync(FIXTURES_DIR, { recursive: true });
  writeFileSync(join(FIXTURES_DIR, "nodes.json"), JSON.stringify(parsedNodes, null, 2) + "\n");

  const themeSnap = await call("theme.get", {});
  writeFileSync(join(FIXTURES_DIR, "theme-sample.json"), JSON.stringify(themeSnap, null, 2) + "\n");

  console.log("Generated fixtures keys:", Object.keys(parsedNodes || {}));
  console.log("Theme sample keys:", Object.keys(themeSnap || {}), "appearance:", themeSnap?.appearance);
  ws.close();
} finally {
  mareProc.kill();
  rmSync(workDir, { recursive: true, force: true });
}
