import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const REPO_ROOT = resolve(__dirname, "..");
const PANEL_SDK_DIR = join(REPO_ROOT, "packages/panel-sdk");
const MANIFEST_PATH = join(PANEL_SDK_DIR, "src.sha256");

function listSrcFiles(dir: string, prefix = "src"): string[] {
  const entries = readdirSync(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const rel = `${prefix}/${entry.name}`;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...listSrcFiles(full, rel));
    } else if (entry.isFile()) {
      files.push(rel);
    }
  }
  return files.sort();
}

export function verifyPanelSdkParity(): { count: number } {
  const raw = readFileSync(MANIFEST_PATH, "utf8");
  const expected = new Map<string, string>();
  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const match = /^([0-9a-f]{64})  (.+)$/.exec(trimmed);
    if (!match) {
      throw new Error(`Invalid src.sha256 line: ${line}`);
    }
    const [, hash, relPath] = match;
    if (expected.has(relPath!)) {
      throw new Error(`Duplicate entry in src.sha256: ${relPath}`);
    }
    expected.set(relPath!, hash!);
  }

  const actualFiles = listSrcFiles(join(PANEL_SDK_DIR, "src"));
  const errors: string[] = [];

  for (const relPath of actualFiles) {
    if (!expected.has(relPath)) {
      errors.push(`Unlisted source file (missing from src.sha256): ${relPath}`);
    }
  }

  for (const [relPath, expectedHash] of expected) {
    const fullPath = join(PANEL_SDK_DIR, relPath);
    let actualHash: string;
    try {
      actualHash = createHash("sha256").update(readFileSync(fullPath)).digest("hex");
    } catch (err) {
      errors.push(`Missing source file ${relPath}: ${err instanceof Error ? err.message : String(err)}`);
      continue;
    }
    if (actualHash !== expectedHash) {
      errors.push(
        `SHA-256 mismatch for ${relPath}: expected ${expectedHash}, got ${actualHash}`,
      );
    }
  }

  if (errors.length > 0) {
    throw new Error(`panel-sdk parity check failed:\n  - ${errors.join("\n  - ")}`);
  }

  return { count: expected.size };
}

if (import.meta.main) {
  try {
    const { count } = verifyPanelSdkParity();
    console.log(`[verify-panel-sdk-parity] verified ${count} files in packages/panel-sdk/src.sha256`);
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}
