import { describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  GENERATED_PATH,
  SCHEMA_PATH,
  generateRpcTypesFromSchema,
  resolvePointer,
} from "./gen-rpc-types";

describe("gen-rpc-types", () => {
  test("app/src/rpc/generated.ts matches app/src/rpc/schema.json without drift", () => {
    const schemaText = readFileSync(SCHEMA_PATH, "utf8");
    expect(schemaText).not.toMatch(/\/(?:mnt|home|Users)\//);

    const schemaObj = JSON.parse(schemaText) as Record<string, unknown>;
    const expected = generateRpcTypesFromSchema(schemaObj);
    const actual = readFileSync(GENERATED_PATH, "utf8");
    expect(actual).toBe(expected);
  });

  test("CLI --verify exits cleanly when in sync and resolvePointer rejects invalid pointers", () => {
    const res = Bun.spawnSync(["bun", "run", "scripts/gen-rpc-types.ts", "--verify"], {
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(res.exitCode).toBe(0);
    expect(() => resolvePointer({}, "relative/path")).toThrow(/Unsupported non-local JSON pointer/);
    expect(() => resolvePointer({}, "#/missing/segment")).toThrow(/Unresolved JSON pointer/);
  });

  test("CLI --verify-against-mare passes when matching and fails non-mutatingly on schema drift", () => {
    const dir = mkdtempSync(join(tmpdir(), "mare-schema-verify-"));
    try {
      const schemaBefore = readFileSync(SCHEMA_PATH, "utf8");
      const generatedBefore = readFileSync(GENERATED_PATH, "utf8");

      const matchingBin = join(dir, "mare-match");
      writeFileSync(
        matchingBin,
        `#!/bin/sh\nexec cat ${JSON.stringify(SCHEMA_PATH)}\n`,
        "utf8",
      );
      chmodSync(matchingBin, 0o755);

      const okRes = Bun.spawnSync(["bun", "run", "scripts/gen-rpc-types.ts", "--verify-against-mare"], {
        env: { ...process.env, MARE_BIN: matchingBin },
        stdout: "pipe",
        stderr: "pipe",
      });
      expect(okRes.exitCode).toBe(0);

      const driftedBin = join(dir, "mare-drift");
      writeFileSync(
        driftedBin,
        `#!/bin/sh\nprintf '{"protocol_version":"9.9","methods":{},"callbacks":{},"notifications":{}}\n'\n`,
        "utf8",
      );
      chmodSync(driftedBin, 0o755);

      const driftRes = Bun.spawnSync(["bun", "run", "scripts/gen-rpc-types.ts", "--verify-against-mare"], {
        env: { ...process.env, MARE_BIN: driftedBin },
        stdout: "pipe",
        stderr: "pipe",
      });
      expect(driftRes.exitCode).not.toBe(0);
      expect(driftRes.stderr.toString()).toContain("Live mare schema drift detected");
      expect(readFileSync(SCHEMA_PATH, "utf8")).toBe(schemaBefore);
      expect(readFileSync(GENERATED_PATH, "utf8")).toBe(generatedBefore);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
