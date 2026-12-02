import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ManifestValidationError,
  buildWebBuildManifest,
  computeDistDigestV1,
  normalizeRelativePath,
  parseCliArgs,
  verifyWebBuildManifest,
} from "./gen-web-build-manifest";
import { buildCiFixturePanelDist } from "../packages/panel-sdk/fixtures/ci-panel/build";

const tempDirs: string[] = [];

function makeTempDir(prefix = "mare-manifest-test-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function sha256Of(text: string): string {
  return `sha256:${createHash("sha256").update(Buffer.from(text, "utf8")).digest("hex")}`;
}

describe("computeDistDigestV1 golden vectors", () => {
  test("empty-tree golden vector matches SHA256('mare-dist-v1\\0')", () => {
    const expected = "sha256:9eb52ef1e7aaac977683e269968ced9ab06c4486c1d454d8ca14a3c368bc8f4a";
    expect(computeDistDigestV1([])).toBe(expected);
  });

  test("multi-file UTF-8 sorted golden vector sorts by UTF-8 bytes rather than UTF-16 code units", () => {
    // Note: U+FF01 ('！') has UTF-8 0xEF 0xBC 0x81 and UTF-16 0xFF01.
    //       U+1F600 ('😀') has UTF-8 0xF0 0x9F 0x98 0x80 and UTF-16 0xD83D 0xDE00.
    // UTF-8 byte order puts 'utf8/！.txt' BEFORE 'utf8/😀.txt' (opposite of JS UTF-16 '<').
    const entries = [
      { path: "utf8/😀.txt", size: 9, sha256: sha256Of("grinning\n") },
      { path: "index.html", size: 14, sha256: sha256Of("<h1>mare</h1>\n") },
      { path: "utf8/！.txt", size: 15, sha256: sha256Of("fullwidth-bang\n") },
      { path: "empty.bin", size: 0, sha256: sha256Of("") },
      { path: "assets/app.js", size: 16, sha256: sha256Of("console.log(1);\n") },
    ];

    const expected = "sha256:6b1fe741e02f6b435d4fa40b584a29dd84519da48e69a5eb547bde156532d0ad";
    expect(computeDistDigestV1(entries)).toBe(expected);
    expect(computeDistDigestV1([...entries].reverse())).toBe(expected);
  });

  test("rejects invalid paths, duplicate entries, and case-collisions", () => {
    const dummySha = sha256Of("x");
    expect(() =>
      computeDistDigestV1([{ path: "../escape.js", size: 1, sha256: dummySha }]),
    ).toThrow(ManifestValidationError);
    expect(() =>
      computeDistDigestV1([{ path: "/abs.js", size: 1, sha256: dummySha }]),
    ).toThrow(ManifestValidationError);
    expect(() =>
      computeDistDigestV1([{ path: "a\\b.js", size: 1, sha256: dummySha }]),
    ).toThrow(ManifestValidationError);
    expect(() =>
      computeDistDigestV1([
        { path: "app.js", size: 1, sha256: dummySha },
        { path: "app.js", size: 1, sha256: dummySha },
      ]),
    ).toThrow(ManifestValidationError);
    expect(() =>
      computeDistDigestV1([
        { path: "App.js", size: 1, sha256: dummySha },
        { path: "app.js", size: 1, sha256: dummySha },
      ]),
    ).toThrow(ManifestValidationError);
  });
});

describe("web-build.json generation and 1:1 disk verification", () => {
  test("generates sorted manifest matching golden vector and verifies cleanly", () => {
    const root = makeTempDir();
    const distDir = join(root, "dist");
    const manifestPath = join(root, "web-build.json");
    mkdirSync(join(distDir, "assets"), { recursive: true });
    mkdirSync(join(distDir, "utf8"), { recursive: true });

    writeFileSync(join(distDir, "index.html"), "<h1>mare</h1>\n");
    writeFileSync(join(distDir, "assets/app.js"), "console.log(1);\n");
    writeFileSync(join(distDir, "empty.bin"), "");
    writeFileSync(join(distDir, "utf8/！.txt"), "fullwidth-bang\n");
    writeFileSync(join(distDir, "utf8/😀.txt"), "grinning\n");

    const sourceCommit = "0123456789abcdef0123456789abcdef01234567";
    const manifest = buildWebBuildManifest({
      distDir,
      manifestPath,
      plugin: "web-ui",
      sourceCommit,
      releaseTag: "v0.1.0",
    });

    expect(manifest.schema_version).toBe(1);
    expect(manifest.plugin).toBe("web-ui");
    expect(manifest.source_commit).toBe(sourceCommit);
    expect(manifest.release_tag).toBe("v0.1.0");
    expect(manifest.dist_digest).toBe(
      "sha256:6b1fe741e02f6b435d4fa40b584a29dd84519da48e69a5eb547bde156532d0ad",
    );
    expect(manifest.files.map((f) => f.path)).toEqual([
      "assets/app.js",
      "empty.bin",
      "index.html",
      "utf8/！.txt",
      "utf8/😀.txt",
    ]);

    const verified = verifyWebBuildManifest({ distDir, manifestPath, expectedPlugin: "web-ui" });
    expect(verified.dist_digest).toBe(manifest.dist_digest);
  });

  test("rejects short source_commit OIDs", () => {
    const root = makeTempDir();
    const distDir = join(root, "dist");
    mkdirSync(distDir, { recursive: true });
    expect(() =>
      buildWebBuildManifest({
        distDir,
        manifestPath: join(root, "web-build.json"),
        sourceCommit: "0123456",
      }),
    ).toThrow(ManifestValidationError);
  });

  test("detects missing file, extra file, size mismatch, sha256 mismatch, and tampered digest", () => {
    const root = makeTempDir();
    const distDir = join(root, "dist");
    const manifestPath = join(root, "web-build.json");
    mkdirSync(distDir, { recursive: true });
    writeFileSync(join(distDir, "index.html"), "hello");
    writeFileSync(join(distDir, "app.js"), "abcd");

    buildWebBuildManifest({ distDir, manifestPath });

    // 1. Extra file on disk
    writeFileSync(join(distDir, "extra.js"), "x");
    expect(() => verifyWebBuildManifest({ distDir, manifestPath })).toThrow(/Extra file/);
    rmSync(join(distDir, "extra.js"));

    // 2. SHA-256 mismatch (same size)
    writeFileSync(join(distDir, "app.js"), "wxyz");
    expect(() => verifyWebBuildManifest({ distDir, manifestPath })).toThrow(/SHA-256 mismatch/);

    // 3. Size mismatch
    writeFileSync(join(distDir, "app.js"), "longer-content");
    expect(() => verifyWebBuildManifest({ distDir, manifestPath })).toThrow(/Size mismatch/);

    // 4. Missing file on disk
    rmSync(join(distDir, "app.js"));
    expect(() => verifyWebBuildManifest({ distDir, manifestPath })).toThrow(/Missing file/);

    // 5. Tampered dist_digest
    writeFileSync(join(distDir, "app.js"), "abcd");
    const raw = JSON.parse(readFileSync(manifestPath, "utf8"));
    raw.dist_digest = `sha256:${"0".repeat(64)}`;
    writeFileSync(manifestPath, JSON.stringify(raw, null, 2));
    expect(() => verifyWebBuildManifest({ distDir, manifestPath })).toThrow(/dist_digest mismatch/);
  });

  test("detects symlinks, case-collisions, and unsorted manifest files", () => {
    const root = makeTempDir();
    const distDir = join(root, "dist");
    const manifestPath = join(root, "web-build.json");
    mkdirSync(distDir, { recursive: true });
    writeFileSync(join(distDir, "index.html"), "ok");
    writeFileSync(join(root, "outside.txt"), "secret");

    buildWebBuildManifest({ distDir, manifestPath });

    // Unsorted manifest files
    const parsed = JSON.parse(readFileSync(manifestPath, "utf8"));
    const first = parsed.files[0];
    parsed.files = [
      { path: "z.js", size: 2, sha256: sha256Of("zz") },
      first,
    ];
    writeFileSync(join(distDir, "z.js"), "zz");
    writeFileSync(manifestPath, JSON.stringify(parsed, null, 2));
    expect(() => verifyWebBuildManifest({ distDir, manifestPath })).toThrow(/UTF-8 byte order/);
    rmSync(join(distDir, "z.js"));

    // Regenerate clean manifest
    buildWebBuildManifest({ distDir, manifestPath });

    // File symlink inside dist
    symlinkSync(join(root, "outside.txt"), join(distDir, "leak.txt"));
    expect(() => verifyWebBuildManifest({ distDir, manifestPath })).toThrow(/Symlinks are forbidden/);
    rmSync(join(distDir, "leak.txt"));

    // Case-collision on disk (Linux case-sensitive FS)
    writeFileSync(join(distDir, "Index.html"), "collision");
    expect(() => verifyWebBuildManifest({ distDir, manifestPath })).toThrow(/case-collision/i);
  });

  test("CLI --generate and --verify exit 0 on valid dist and 1 on mismatch", () => {
    const root = makeTempDir();
    const distDir = join(root, "dist");
    const manifestPath = join(root, "web-build.json");
    mkdirSync(distDir, { recursive: true });
    writeFileSync(join(distDir, "index.html"), "<h1>cli</h1>\n");

    const gen = Bun.spawnSync(
      [
        "bun",
        "run",
        "scripts/gen-web-build-manifest.ts",
        "--generate",
        "--dir",
        distDir,
        "--manifest",
        manifestPath,
      ],
      { stdout: "pipe", stderr: "pipe" },
    );
    expect(gen.exitCode).toBe(0);

    const verOk = Bun.spawnSync(
      [
        "bun",
        "run",
        "scripts/gen-web-build-manifest.ts",
        "--verify",
        "--dir",
        distDir,
        "--manifest",
        manifestPath,
      ],
      { stdout: "pipe", stderr: "pipe" },
    );
    expect(verOk.exitCode).toBe(0);

    writeFileSync(join(distDir, "index.html"), "<h1>tampered</h1>\n");
    const verFail = Bun.spawnSync(
      [
        "bun",
        "run",
        "scripts/gen-web-build-manifest.ts",
        "--verify",
        "--dir",
        distDir,
        "--manifest",
        manifestPath,
      ],
      { stdout: "pipe", stderr: "pipe" },
    );
    expect(verFail.exitCode).toBe(1);

    // Bare "--" forwarding works via parseCliArgs and bun run CLI
    const parsedWithDashDash = parseCliArgs([
      "--",
      "--generate",
      "--dir",
      distDir,
      "--manifest",
      manifestPath,
    ]);
    expect(parsedWithDashDash.mode).toBe("generate");

    const genDashDash = Bun.spawnSync(
      [
        "bun",
        "run",
        "scripts/gen-web-build-manifest.ts",
        "--",
        "--generate",
        "--dir",
        distDir,
        "--manifest",
        manifestPath,
      ],
      { stdout: "pipe", stderr: "pipe" },
    );
    expect(genDashDash.exitCode).toBe(0);
  });

  test("rejects DEL/C1 control chars in paths, whitespace sourceCommit/releaseTag, non-string rec.path, and control-char release_tag in verify", () => {
    expect(() => normalizeRelativePath("bad\x7fpath.js")).toThrow(ManifestValidationError);
    expect(() => normalizeRelativePath("bad\u0085path.js")).toThrow(ManifestValidationError);

    const root = makeTempDir();
    const distDir = join(root, "dist");
    const manifestPath = join(root, "web-build.json");
    mkdirSync(distDir, { recursive: true });
    writeFileSync(join(distDir, "index.html"), "ok");

    expect(() =>
      buildWebBuildManifest({ distDir, manifestPath, sourceCommit: "   " }),
    ).toThrow(ManifestValidationError);
    expect(() =>
      buildWebBuildManifest({ distDir, manifestPath, releaseTag: "   " }),
    ).toThrow(ManifestValidationError);

    buildWebBuildManifest({ distDir, manifestPath });

    // Non-string rec.path in manifest must fail cleanly without coercing to string
    const badPathManifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    badPathManifest.files = [{ path: 123, size: 2, sha256: sha256Of("ok") }];
    writeFileSync(manifestPath, JSON.stringify(badPathManifest, null, 2));
    expect(() => verifyWebBuildManifest({ distDir, manifestPath })).toThrow(/must be a string/);

    // Control characters in release_tag must fail verification
    buildWebBuildManifest({ distDir, manifestPath });
    const badTagManifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    badTagManifest.release_tag = "v1.0.0\ninjected";
    writeFileSync(manifestPath, JSON.stringify(badTagManifest, null, 2));
    expect(() => verifyWebBuildManifest({ distDir, manifestPath })).toThrow(/Invalid release_tag/);
  });

  test("CI fixture panel builds HTML and verifies web-build.json without cyclic dependency", async () => {
    const root = makeTempDir("ci-fixture-manifest-");
    const distDir = join(root, "dist");
    const manifestPath = join(root, "web-build.json");
    const built = await buildCiFixturePanelDist({ outDir: distDir });
    expect(built.html).toContain("<script>");
    expect(built.html).not.toContain('type="module"');
    const commit = "a".repeat(40);
    const manifest = buildWebBuildManifest({
      distDir,
      manifestPath,
      plugin: "ci-fixture-panel",
      sourceCommit: commit,
      releaseTag: "v0.1.0",
    });
    const verified = verifyWebBuildManifest({
      distDir,
      manifestPath,
      expectedPlugin: "ci-fixture-panel",
      expectedSourceCommit: commit,
      expectedReleaseTag: "v0.1.0",
    });
    expect(verified.dist_digest).toBe(manifest.dist_digest);
    expect(verified.files.map((f) => f.path)).toEqual(["panels/ci-fixture.html"]);
  });

  test("#33 C-24: --verify enforces --release-tag and --source-commit identity checks and rejects missing/empty values", () => {
    const root = makeTempDir("verify-identity-");
    const distDir = join(root, "dist");
    const manifestPath = join(root, "web-build.json");
    mkdirSync(distDir, { recursive: true });
    writeFileSync(join(distDir, "index.html"), "<h1>identity</h1>\n");

    const realCommit = "a".repeat(40);
    const wrongCommit = "1".repeat(40);
    buildWebBuildManifest({
      distDir,
      manifestPath,
      sourceCommit: realCommit,
      releaseTag: "v1.2.3",
    });

    // Exact match passes
    const pass = Bun.spawnSync(
      [
        "bun",
        "run",
        "scripts/gen-web-build-manifest.ts",
        "--verify",
        "--dir",
        distDir,
        "--manifest",
        manifestPath,
        "--release-tag",
        "v1.2.3",
        "--source-commit",
        realCommit,
      ],
      { stdout: "pipe", stderr: "pipe" },
    );
    expect(pass.exitCode).toBe(0);

    // Mismatched release tag or commit exits 1
    const badTag = Bun.spawnSync(
      [
        "bun",
        "run",
        "scripts/gen-web-build-manifest.ts",
        "--verify",
        "--dir",
        distDir,
        "--manifest",
        manifestPath,
        "--release-tag",
        "v999.fixture",
      ],
      { stdout: "pipe", stderr: "pipe" },
    );
    expect(badTag.exitCode).toBe(1);
    expect(badTag.stderr.toString()).toContain("Expected release_tag");

    const badCommit = Bun.spawnSync(
      [
        "bun",
        "run",
        "scripts/gen-web-build-manifest.ts",
        "--verify",
        "--dir",
        distDir,
        "--manifest",
        manifestPath,
        "--source-commit",
        wrongCommit,
      ],
      { stdout: "pipe", stderr: "pipe" },
    );
    expect(badCommit.exitCode).toBe(1);
    expect(badCommit.stderr.toString()).toContain("Expected source_commit");

    // Unsigned manifest fails when identity flags are passed
    buildWebBuildManifest({ distDir, manifestPath });
    expect(() =>
      verifyWebBuildManifest({
        distDir,
        manifestPath,
        expectedReleaseTag: "v1.2.3",
      }),
    ).toThrow(/Expected release_tag/);

    expect(() => parseCliArgs(["--verify", "--release-tag"])).toThrow(/Missing value/);
    expect(() =>
      verifyWebBuildManifest({ distDir, manifestPath, expectedReleaseTag: "" }),
    ).toThrow(/Invalid expected release_tag/);
  });

  test("#33 C-07 & C-26: release.yaml keeps release tags immutable and ci.yaml manual E2E prepares manifest, extension, and faux mare", () => {
    const releaseYaml = readFileSync(".github/workflows/release.yaml", "utf8");
    expect(releaseYaml).toContain("git push --force origin release");
    expect(releaseYaml).toContain('git push origin "refs/tags/v$VERSION"');
    expect(releaseYaml).not.toMatch(/git push\s+(?:-f|--force)[^\n]*v\$VERSION/);

    const ciYaml = readFileSync(".github/workflows/ci.yaml", "utf8");
    expect(ciYaml).toContain("bun run build:manifest");
    expect(ciYaml).toContain("bun run verify:manifest");
    expect(ciYaml).toContain("--features faux");
    expect(ciYaml).not.toContain('-o "$RUNNER_TEMP/dl/mare-asset"');
    expect(ciYaml).not.toContain('--pattern "*linux*"');
  });
});
