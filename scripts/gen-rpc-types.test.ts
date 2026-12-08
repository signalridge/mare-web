import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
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
});
