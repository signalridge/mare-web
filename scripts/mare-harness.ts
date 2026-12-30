import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

export const REPO_ROOT = resolve(__dirname, "..");
export const DIST_INDEX = join(REPO_ROOT, "plugins/web-ui/dist/index.html");
export const MANIFEST_PATH = join(REPO_ROOT, "plugins/web-ui/web-build.json");

const parsedTimeoutScale = Number(process.env.MARE_E2E_TIMEOUT_SCALE);
export const E2E_TIMEOUT_SCALE =
  Number.isFinite(parsedTimeoutScale) && parsedTimeoutScale > 0 ? parsedTimeoutScale : 1;

export function scaleTimeout(ms: number): number {
  return Math.ceil(ms * E2E_TIMEOUT_SCALE);
}

export interface MareTestHarness {
  workDir: string;
  wsDir: string;
  baseUrl: string;
  port: number;
  token: string;
  env: Record<string, string | undefined>;
  mareBin: string;
  stopServer: () => void;
  restartServer: () => Promise<void>;
  cleanup: () => void;
}

function getFreePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const srv = createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      if (!addr || typeof addr === "string") {
        srv.close(() => reject(new Error("Failed to resolve ephemeral port")));
        return;
      }
      const { port } = addr;
      srv.close((err) => {
        if (err) reject(err);
        else resolvePort(port);
      });
    });
  });
}

export function runGit(cwd: string, args: string[], env: Record<string, string | undefined>) {
  const res = spawnSync(
    "env",
    ["-u", "GIT_DIR", "-u", "GIT_WORK_TREE", "-u", "GIT_INDEX_FILE", "git", ...args],
    { cwd, env: env as NodeJS.ProcessEnv, encoding: "utf8" },
  );
  if (res.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${res.stderr}`);
  }
}

export async function startMareWebHarness(opts?: {
  fauxScript?: unknown[];
  preset?: string;
  set?: string[];
  extraPlugins?: Record<string, string>;
  extraPluginDirs?: Record<string, string>;
}): Promise<MareTestHarness> {
  const mareBin = process.env.MARE_BIN || "mare";
  if (!existsSync(DIST_INDEX)) {
    throw new Error(`Missing built UI at ${DIST_INDEX}; run 'bun run build' first.`);
  }
  if (!existsSync(MANIFEST_PATH)) {
    throw new Error(`Missing build manifest at ${MANIFEST_PATH}; run 'bun run build:manifest' first.`);
  }

  const tmpBase = process.env.TMPDIR || tmpdir();
  mkdirSync(tmpBase, { recursive: true });
  const workDir = mkdtempSync(join(tmpBase, "mare-web-harness-"));
  const homeDir = join(workDir, "home");
  const cfgDir = join(workDir, "config", "mare");
  const stateDir = join(workDir, "state");
  const dataDir = join(workDir, "data");
  const pkgRepo = join(workDir, "pkg-repo");
  const wsDir = join(workDir, "workspace");
  mkdirSync(homeDir, { recursive: true });
  mkdirSync(cfgDir, { recursive: true });
  mkdirSync(stateDir, { recursive: true });
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(wsDir, { recursive: true });

  const env: Record<string, string | undefined> = {
    ...process.env,
    HOME: homeDir,
    XDG_CONFIG_HOME: join(workDir, "config"),
    XDG_STATE_HOME: stateDir,
    XDG_DATA_HOME: dataDir,
    TMPDIR: workDir,
  };

  if (opts?.fauxScript) {
    const scriptPath = join(workDir, "faux-script.json");
    writeFileSync(scriptPath, JSON.stringify(opts.fauxScript));
    env.MARE_FAUX_SCRIPT = scriptPath;
  }

  mkdirSync(pkgRepo, { recursive: true });
  for (const rel of ["LICENSE", "mare-plugin.toml", "plugins"]) {
    cpSync(join(REPO_ROOT, rel), join(pkgRepo, rel), { recursive: true });
  }
  runGit(pkgRepo, ["init", "-b", "release"], env);
  runGit(pkgRepo, ["config", "user.name", "smoke"], env);
  runGit(pkgRepo, ["config", "user.email", "smoke@example.com"], env);
  runGit(pkgRepo, ["add", "-f", "LICENSE", "mare-plugin.toml", "plugins"], env);
  runGit(pkgRepo, ["commit", "-m", "release build"], env);

  const pluginSpecs = [`  { "file://${pkgRepo}", branch = "release" },`];
  if (opts?.extraPlugins) {
    for (const [pluginName, luaSource] of Object.entries(opts.extraPlugins)) {
      const extraRepo = join(workDir, `extra-pkg-${pluginName}`);
      const pDir = join(extraRepo, "plugins", pluginName);
      mkdirSync(pDir, { recursive: true });
      writeFileSync(
        join(extraRepo, "mare-plugin.toml"),
        `name = "test/${pluginName}"\nversion = "0.1.0"\nrequires = ">=1.0.0"\n`,
      );
      writeFileSync(
        join(pDir, "mare-plugin.toml"),
        `name = "${pluginName}"\nversion = "0.1.0"\ndescription = "Test helper plugin"\ncategory = "tools"\nrequires = ">=1.0.0"\nlicense = "MIT"\n`,
      );
      writeFileSync(join(pDir, "init.lua"), luaSource);
      runGit(extraRepo, ["init", "-b", "release"], env);
      runGit(extraRepo, ["config", "user.name", "smoke"], env);
      runGit(extraRepo, ["config", "user.email", "smoke@example.com"], env);
      runGit(extraRepo, ["add", "-A"], env);
      runGit(extraRepo, ["commit", "-m", `plugin ${pluginName}`], env);
      pluginSpecs.push(`  { "file://${extraRepo}", branch = "release" },`);
    }
  }
  if (opts?.extraPluginDirs) {
    for (const [pluginName, srcDir] of Object.entries(opts.extraPluginDirs)) {
      const extraRepo = join(workDir, `extra-dir-pkg-${pluginName}`);
      const pDir = join(extraRepo, "plugins", pluginName);
      mkdirSync(join(extraRepo, "plugins"), { recursive: true });
      cpSync(join(REPO_ROOT, "LICENSE"), join(extraRepo, "LICENSE"));
      cpSync(srcDir, pDir, { recursive: true });
      writeFileSync(
        join(extraRepo, "mare-plugin.toml"),
        `name = "test/${pluginName}"\nversion = "1.0.0"\nrequires = ">=1.0.0"\n`,
      );
      runGit(extraRepo, ["init", "-b", "release"], env);
      runGit(extraRepo, ["config", "user.name", "smoke"], env);
      runGit(extraRepo, ["config", "user.email", "smoke@example.com"], env);
      runGit(extraRepo, ["add", "-A"], env);
      runGit(extraRepo, ["commit", "-m", `plugin dir ${pluginName}`], env);
      pluginSpecs.push(`  { "file://${extraRepo}", branch = "release" },`);
    }
  }

  writeFileSync(join(cfgDir, "init.lua"), `mare.plugins.add {\n${pluginSpecs.join("\n")}\n}\n`);

  const syncRes = spawnSync(mareBin, ["plugin", "sync"], {
    cwd: wsDir,
    env: env as NodeJS.ProcessEnv,
    encoding: "utf8",
  });
  if (syncRes.status !== 0) {
    rmSync(workDir, { recursive: true, force: true });
    throw new Error(
      `mare plugin sync failed:\n${syncRes.stdout}\n${syncRes.stderr}`,
    );
  }

  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const args = [
    "--web-listen",
    `127.0.0.1:${port}`,
    "-C",
    wsDir,
    "--set",
    "model=faux/echo",
    "--set",
    'webserver.accept_partial=["fs_host_protect"]',
    "--set",
    'plugins.permissions.accept_partial=["fs_host_protect"]',
    // Scripted replies are handed out in request order; keep background summaries from taking one.
    "--set",
    "plugins.compact.background=false",
  ];
  if (opts?.preset) {
    args.push("--set", `plugins.permissions.preset=${opts.preset}`);
  }
  if (opts?.set) {
    for (const pair of opts.set) {
      args.push("--set", pair);
    }
  }

  let mareProc: ChildProcess | null = null;
  const startServer = async () => {
    const stderrChunks: Buffer[] = [];
    const child = spawn(mareBin, args, {
      cwd: wsDir,
      env: env as NodeJS.ProcessEnv,
      stdio: ["ignore", "ignore", "pipe"],
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderrChunks.push(chunk);
    });
    mareProc = child;

    const readyDeadline = Date.now() + scaleTimeout(10_000);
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
      await delay(50);
    }
    if (!ready) {
      const errText = Buffer.concat(stderrChunks).toString("utf8");
      child.kill("SIGKILL");
      throw new Error(`mare --web-listen timed out: ${errText}`);
    }
  };

  try {
    await startServer();
  } catch (err) {
    rmSync(workDir, { recursive: true, force: true });
    throw err;
  }

  const readCurrentToken = () => {
    const urlRes = spawnSync(mareBin, ["web", "url"], {
      cwd: wsDir,
      env: env as NodeJS.ProcessEnv,
      encoding: "utf8",
    });
    const printedUrl = (urlRes.stdout ?? "").trim().split(/\s+/).find((s) => s.startsWith("http"));
    return printedUrl && new URL(printedUrl).searchParams.get("token")
      ? new URL(printedUrl).searchParams.get("token")!
      : readFileSync(join(stateDir, "mare/host/token"), "utf8").trim();
  };
  let token = readCurrentToken();

  const stopServer = () => {
    if (mareProc) {
      mareProc.kill("SIGKILL");
      mareProc = null;
    }
  };

  return {
    workDir,
    wsDir,
    baseUrl,
    port,
    get token() {
      return token;
    },
    env,
    mareBin,
    stopServer,
    restartServer: async () => {
      stopServer();
      await delay(200);
      await startServer();
      token = readCurrentToken();
    },
    cleanup: () => {
      stopServer();
      rmSync(workDir, { recursive: true, force: true });
    },
  };
}
