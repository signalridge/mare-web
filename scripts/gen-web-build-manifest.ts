import { createHash } from "node:crypto";
import {
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import {
  formatProvenanceDisplay,
  isValidFullOid,
  isValidReleaseTag,
  isValidSha256Digest,
  type WebBuildFileEntry,
  type WebBuildManifest,
} from "../packages/panel-sdk/src";

export { formatProvenanceDisplay, isValidFullOid, isValidReleaseTag, isValidSha256Digest };
export type { WebBuildFileEntry, WebBuildManifest };

const DIST_DIGEST_PREFIX = Buffer.from("mare-dist-v1\0", "utf8");
const SHA256_HEX_RE = /^sha256:([0-9a-f]{64})$/;
const REPO_ROOT = resolve(__dirname, "..");
const DEFAULT_DIST_DIR = join(REPO_ROOT, "plugins/web-ui/dist");
const DEFAULT_MANIFEST_PATH = join(REPO_ROOT, "plugins/web-ui/web-build.json");
const DEFAULT_PLUGIN = "web-ui";

export class ManifestValidationError extends Error {
  override readonly name = "ManifestValidationError";
  constructor(
    message: string,
    readonly errors: string[] = [message],
  ) {
    super(message);
  }
}

export function compareUtf8Bytes(a: Uint8Array, b: Uint8Array): number {
  const minLen = Math.min(a.length, b.length);
  for (let i = 0; i < minLen; i++) {
    const diff = a[i]! - b[i]!;
    if (diff !== 0) return diff;
  }
  return a.length - b.length;
}

export function normalizeRelativePath(rawPath: string): string {
  if (typeof rawPath !== "string" || rawPath.length === 0) {
    throw new ManifestValidationError(`Invalid empty relative path`);
  }
  if (rawPath.includes("\\")) {
    throw new ManifestValidationError(`Backslash is forbidden in relative path: ${rawPath}`);
  }
  if (rawPath.startsWith("/") || rawPath.endsWith("/")) {
    throw new ManifestValidationError(`Path must not start or end with '/': ${rawPath}`);
  }
  for (let i = 0; i < rawPath.length; i++) {
    const code = rawPath.charCodeAt(i);
    if (code < 0x20 || code === 0x7f || (code >= 0x80 && code <= 0x9f)) {
      throw new ManifestValidationError(`Control character forbidden in relative path: ${rawPath}`);
    }
  }
  const segments = rawPath.split("/");
  for (const seg of segments) {
    if (seg.length === 0 || seg === "." || seg === "..") {
      throw new ManifestValidationError(`Invalid path segment '${seg}' in: ${rawPath}`);
    }
  }
  return rawPath;
}

function decodeSha256Raw(digest: string, contextPath: string): Buffer {
  const match = SHA256_HEX_RE.exec(digest);
  if (!match?.[1]) {
    throw new ManifestValidationError(`Invalid sha256 digest for '${contextPath}': ${digest}`);
  }
  return Buffer.from(match[1], "hex");
}

/**
 * Compute the canonical `mare-dist-v1` digest matching mare core byte-for-byte:
 * `"sha256:" + sha256_hex("mare-dist-v1\0" || concat(u32be(path_bytes.len) || path_bytes || u64be(size) || raw_sha256_32))`
 * with entries sorted by normalized relative UTF-8 path bytes ascending.
 */
export function computeDistDigestV1(files: readonly WebBuildFileEntry[]): string {
  const prepared = files.map((entry) => {
    const normPath = normalizeRelativePath(entry.path);
    if (!Number.isSafeInteger(entry.size) || entry.size < 0) {
      throw new ManifestValidationError(`Invalid size for '${normPath}': ${entry.size}`);
    }
    const pathBytes = Buffer.from(normPath, "utf8");
    const rawSha256 = decodeSha256Raw(entry.sha256, normPath);
    return {
      path: normPath,
      pathBytes,
      size: entry.size,
      rawSha256,
    };
  });

  prepared.sort((a, b) => compareUtf8Bytes(a.pathBytes, b.pathBytes));

  const seenExact = new Set<string>();
  const seenFolded = new Set<string>();
  for (const item of prepared) {
    if (seenExact.has(item.path)) {
      throw new ManifestValidationError(`Duplicate file entry: ${item.path}`);
    }
    seenExact.add(item.path);
    const folded = item.path.toLowerCase();
    if (seenFolded.has(folded)) {
      throw new ManifestValidationError(`Case-collision detected for path: ${item.path}`);
    }
    seenFolded.add(folded);
  }

  const hasher = createHash("sha256");
  hasher.update(DIST_DIGEST_PREFIX);

  const lenBuf = Buffer.allocUnsafe(4);
  const sizeBuf = Buffer.allocUnsafe(8);
  for (const item of prepared) {
    lenBuf.writeUInt32BE(item.pathBytes.byteLength, 0);
    sizeBuf.writeBigUInt64BE(BigInt(item.size), 0);
    hasher.update(lenBuf);
    hasher.update(item.pathBytes);
    hasher.update(sizeBuf);
    hasher.update(item.rawSha256);
  }

  return `sha256:${hasher.digest("hex")}`;
}

export function scanDistDirectory(distDir: string): WebBuildFileEntry[] {
  let rootStat;
  try {
    rootStat = lstatSync(distDir);
  } catch (err) {
    throw new ManifestValidationError(
      `Dist directory does not exist or cannot be stat'd: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (rootStat.isSymbolicLink()) {
    throw new ManifestValidationError(`Dist directory must not be a symlink`);
  }
  if (!rootStat.isDirectory()) {
    throw new ManifestValidationError(`Dist path is not a directory`);
  }

  const entries: Array<{ entry: WebBuildFileEntry; pathBytes: Buffer }> = [];
  const seenFoldedDirs = new Set<string>();
  const seenFoldedFiles = new Set<string>();

  const walk = (absDir: string, relPrefix: string): void => {
    const dirEntries = readdirSync(absDir, { withFileTypes: true });
    for (const dirent of dirEntries) {
      const relPath = relPrefix ? `${relPrefix}/${dirent.name}` : dirent.name;
      const normPath = normalizeRelativePath(relPath);
      const absPath = join(absDir, dirent.name);
      const st = lstatSync(absPath);

      if (st.isSymbolicLink()) {
        throw new ManifestValidationError(`Symlinks are forbidden in dist: ${normPath}`);
      }
      if (st.isDirectory()) {
        const foldedDir = normPath.toLowerCase();
        if (seenFoldedDirs.has(foldedDir)) {
          throw new ManifestValidationError(`Directory case-collision in dist: ${normPath}`);
        }
        seenFoldedDirs.add(foldedDir);
        walk(absPath, normPath);
        continue;
      }
      if (!st.isFile()) {
        throw new ManifestValidationError(`Non-regular file forbidden in dist: ${normPath}`);
      }

      const foldedFile = normPath.toLowerCase();
      if (seenFoldedFiles.has(foldedFile)) {
        throw new ManifestValidationError(`File case-collision in dist: ${normPath}`);
      }
      seenFoldedFiles.add(foldedFile);

      const bytes = readFileSync(absPath);
      const sha256 = `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
      entries.push({
        entry: {
          path: normPath,
          size: bytes.byteLength,
          sha256,
        },
        pathBytes: Buffer.from(normPath, "utf8"),
      });
    }
  };

  walk(distDir, "");

  // Ensure files and directories do not collide case-insensitively on the same path.
  for (const item of entries) {
    if (seenFoldedDirs.has(item.entry.path.toLowerCase())) {
      throw new ManifestValidationError(`Path collides with directory name: ${item.entry.path}`);
    }
  }

  entries.sort((a, b) => compareUtf8Bytes(a.pathBytes, b.pathBytes));
  return entries.map((item) => item.entry);
}

export interface GenerateManifestOptions {
  distDir?: string;
  manifestPath?: string;
  plugin?: string;
  sourceCommit?: string;
  releaseTag?: string;
  write?: boolean;
}

export function buildWebBuildManifest(options?: GenerateManifestOptions): WebBuildManifest {
  const distDir = options?.distDir ?? DEFAULT_DIST_DIR;
  const plugin = (options?.plugin ?? DEFAULT_PLUGIN).trim();
  if (!plugin) {
    throw new ManifestValidationError(`Plugin name must be non-empty`);
  }

  let sourceCommit: string | undefined;
  if (options?.sourceCommit !== undefined) {
    const trimmed = options.sourceCommit.trim().toLowerCase();
    if (!isValidFullOid(trimmed)) {
      throw new ManifestValidationError(
        `source_commit must be a full 40- or 64-character hex Git OID, got '${options.sourceCommit}'`,
      );
    }
    sourceCommit = trimmed;
  }

  let releaseTag: string | undefined;
  if (options?.releaseTag !== undefined) {
    if (!isValidReleaseTag(options.releaseTag)) {
      throw new ManifestValidationError(
        `release_tag must be a non-empty string without control characters`,
      );
    }
    releaseTag = options.releaseTag.trim();
  }

  const files = scanDistDirectory(distDir);
  const distDigest = computeDistDigestV1(files);

  const manifest: WebBuildManifest = {
    schema_version: 1,
    plugin,
    ...(sourceCommit ? { source_commit: sourceCommit } : {}),
    ...(releaseTag ? { release_tag: releaseTag } : {}),
    dist_digest: distDigest,
    files,
  };

  if (options?.write !== false) {
    const outPath = options?.manifestPath ?? DEFAULT_MANIFEST_PATH;
    const outDir = dirname(outPath);
    mkdirSync(outDir, { recursive: true });
    const tmpPath = join(
      outDir,
      `.web-build.json.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`,
    );
    try {
      writeFileSync(tmpPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
      renameSync(tmpPath, outPath);
    } catch (err) {
      rmSync(tmpPath, { force: true });
      throw err;
    }
  }

  return manifest;
}

export interface VerifyManifestOptions {
  distDir?: string;
  manifestPath?: string;
  expectedPlugin?: string;
  expectedSourceCommit?: string;
  expectedReleaseTag?: string;
}

export function verifyWebBuildManifest(options?: VerifyManifestOptions): WebBuildManifest {
  const distDir = options?.distDir ?? DEFAULT_DIST_DIR;
  const manifestPath = options?.manifestPath ?? DEFAULT_MANIFEST_PATH;

  let rawText: string;
  try {
    const st = lstatSync(manifestPath);
    if (st.isSymbolicLink() || !st.isFile()) {
      throw new ManifestValidationError(`Manifest path must be a regular file`);
    }
    rawText = readFileSync(manifestPath, "utf8");
  } catch (err) {
    if (err instanceof ManifestValidationError) throw err;
    throw new ManifestValidationError(
      `Failed to read manifest: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch (err) {
    throw new ManifestValidationError(
      `Invalid JSON in manifest: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new ManifestValidationError(`Manifest root must be a JSON object`);
  }
  const obj = parsed as Record<string, unknown>;
  const errors: string[] = [];

  if (obj.schema_version !== 1) {
    errors.push(`Unsupported schema_version: ${String(obj.schema_version)}`);
  }
  if (typeof obj.plugin !== "string" || obj.plugin.trim().length === 0) {
    errors.push(`Missing or invalid plugin name`);
  } else if (options?.expectedPlugin && obj.plugin !== options.expectedPlugin) {
    errors.push(`Expected plugin '${options.expectedPlugin}', got '${obj.plugin}'`);
  }
  if (obj.source_commit !== undefined && !isValidFullOid(obj.source_commit as string)) {
    errors.push(`Invalid source_commit OID: ${String(obj.source_commit)}`);
  }
  if (obj.release_tag !== undefined && !isValidReleaseTag(obj.release_tag as string)) {
    errors.push(`Invalid release_tag`);
  }
  if (options?.expectedSourceCommit !== undefined) {
    if (!isValidFullOid(options.expectedSourceCommit)) {
      errors.push(`Invalid expected source_commit OID: '${options.expectedSourceCommit}'`);
    } else if (obj.source_commit !== options.expectedSourceCommit) {
      errors.push(
        `Expected source_commit '${options.expectedSourceCommit}', got '${String(obj.source_commit ?? "<missing>")}'`,
      );
    }
  }
  if (options?.expectedReleaseTag !== undefined) {
    if (!isValidReleaseTag(options.expectedReleaseTag)) {
      errors.push(`Invalid expected release_tag: '${options.expectedReleaseTag}'`);
    } else if (obj.release_tag !== options.expectedReleaseTag) {
      errors.push(
        `Expected release_tag '${options.expectedReleaseTag}', got '${String(obj.release_tag ?? "<missing>")}'`,
      );
    }
  }
  if (!isValidSha256Digest(obj.dist_digest as string)) {
    errors.push(`Invalid dist_digest: ${String(obj.dist_digest)}`);
  }
  if (!Array.isArray(obj.files)) {
    errors.push(`Manifest 'files' must be an array`);
  }

  if (errors.length > 0) {
    throw new ManifestValidationError(errors.join("; "), errors);
  }

  const rawFiles = obj.files as unknown[];
  const manifestEntries: WebBuildFileEntry[] = [];
  const seenExact = new Set<string>();
  const seenFolded = new Set<string>();
  let prevPathBytes: Buffer | null = null;

  for (let i = 0; i < rawFiles.length; i++) {
    const item = rawFiles[i];
    if (typeof item !== "object" || item === null || Array.isArray(item)) {
      errors.push(`files[${i}] must be an object`);
      continue;
    }
    const rec = item as Record<string, unknown>;
    if (typeof rec.path !== "string") {
      errors.push(`files[${i}].path must be a string`);
      continue;
    }
    let normPath: string;
    try {
      normPath = normalizeRelativePath(rec.path);
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err));
      continue;
    }

    if (seenExact.has(normPath)) {
      errors.push(`Duplicate path in manifest: ${normPath}`);
    }
    seenExact.add(normPath);

    const folded = normPath.toLowerCase();
    if (seenFolded.has(folded)) {
      errors.push(`Case-collision in manifest: ${normPath}`);
    }
    seenFolded.add(folded);

    const pathBytes = Buffer.from(normPath, "utf8");
    if (prevPathBytes && compareUtf8Bytes(prevPathBytes, pathBytes) >= 0) {
      errors.push(`Manifest files not strictly sorted in UTF-8 byte order at: ${normPath}`);
    }
    prevPathBytes = pathBytes;

    if (typeof rec.size !== "number" || !Number.isSafeInteger(rec.size) || rec.size < 0) {
      errors.push(`Invalid size for '${normPath}': ${String(rec.size)}`);
    }
    if (!isValidSha256Digest(rec.sha256 as string)) {
      errors.push(`Invalid sha256 for '${normPath}': ${String(rec.sha256)}`);
    }

    if (errors.length === 0) {
      manifestEntries.push({
        path: normPath,
        size: rec.size as number,
        sha256: rec.sha256 as string,
      });
    }
  }

  if (errors.length > 0) {
    throw new ManifestValidationError(errors.join("; "), errors);
  }

  const expectedDigest = computeDistDigestV1(manifestEntries);
  if (expectedDigest !== obj.dist_digest) {
    errors.push(`dist_digest mismatch: manifest has ${String(obj.dist_digest)}, computed ${expectedDigest}`);
  }

  const diskFiles = scanDistDirectory(distDir);
  const diskByPath = new Map(diskFiles.map((f) => [f.path, f]));
  const manifestByPath = new Map(manifestEntries.map((f) => [f.path, f]));

  for (const expected of manifestEntries) {
    const actual = diskByPath.get(expected.path);
    if (!actual) {
      errors.push(`Missing file on disk: ${expected.path}`);
      continue;
    }
    if (actual.size !== expected.size) {
      errors.push(`Size mismatch for '${expected.path}': expected ${expected.size}, got ${actual.size}`);
    }
    if (actual.sha256 !== expected.sha256) {
      errors.push(
        `SHA-256 mismatch for '${expected.path}': expected ${expected.sha256}, got ${actual.sha256}`,
      );
    }
  }

  for (const actual of diskFiles) {
    if (!manifestByPath.has(actual.path)) {
      errors.push(`Extra file on disk not listed in manifest: ${actual.path}`);
    }
  }

  if (errors.length > 0) {
    throw new ManifestValidationError(errors.join("; "), errors);
  }

  return parsed as WebBuildManifest;
}

export function parseCliArgs(argv: string[]): {
  mode: "generate" | "verify";
  distDir: string;
  manifestPath: string;
  plugin?: string;
  sourceCommit?: string;
  releaseTag?: string;
} {
  let mode: "generate" | "verify" | null = null;
  let distDir = DEFAULT_DIST_DIR;
  let manifestPath = DEFAULT_MANIFEST_PATH;
  let plugin: string | undefined;
  let sourceCommit = process.env.MARE_WEB_SOURCE_COMMIT || undefined;
  let releaseTag = process.env.MARE_WEB_RELEASE_TAG || undefined;

  const takeValue = (flag: string, idx: number): string => {
    if (idx + 1 >= argv.length) {
      throw new Error(`Missing value for ${flag}`);
    }
    return argv[idx + 1]!;
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--") {
      continue;
    } else if (arg === "--generate") {
      if (mode && mode !== "generate") throw new Error("Cannot combine --generate and --verify");
      mode = "generate";
    } else if (arg === "--verify") {
      if (mode && mode !== "verify") throw new Error("Cannot combine --generate and --verify");
      mode = "verify";
    } else if (arg === "--dir") {
      distDir = resolve(takeValue(arg, i));
      i += 1;
    } else if (arg === "--manifest" || arg === "--out") {
      manifestPath = resolve(takeValue(arg, i));
      i += 1;
    } else if (arg === "--plugin") {
      plugin = takeValue(arg, i);
      i += 1;
    } else if (arg === "--source-commit") {
      sourceCommit = takeValue(arg, i);
      i += 1;
    } else if (arg === "--release-tag") {
      releaseTag = takeValue(arg, i);
      i += 1;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  if (!mode) {
    throw new Error("Specify either --generate or --verify");
  }

  return { mode, distDir, manifestPath, plugin, sourceCommit, releaseTag };
}

if ((typeof require !== "undefined" && typeof module !== "undefined" && require.main === module) || (Boolean(process.argv[1]) && resolve(process.argv[1]) === __filename)) {
  try {
    const args = parseCliArgs(process.argv.slice(2));
    if (args.mode === "generate") {
      const manifest = buildWebBuildManifest({
        distDir: args.distDir,
        manifestPath: args.manifestPath,
        plugin: args.plugin,
        sourceCommit: args.sourceCommit,
        releaseTag: args.releaseTag,
      });
      console.log(
        `[web-build.json] generated ${manifest.files.length} files, dist_digest=${manifest.dist_digest}`,
      );
    } else {
      const manifest = verifyWebBuildManifest({
        distDir: args.distDir,
        manifestPath: args.manifestPath,
        expectedPlugin: args.plugin,
        expectedSourceCommit: args.sourceCommit,
        expectedReleaseTag: args.releaseTag,
      });
      console.log(
        `[web-build.json] verified ${manifest.files.length} files, dist_digest=${manifest.dist_digest}`,
      );
    }
  } catch (err) {
    console.error(`[web-build.json] ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}
