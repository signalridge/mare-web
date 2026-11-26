import { expect, test } from "bun:test";
import { NODE_RENDERER_READY } from "../src/index";

test("node-renderer workspace package resolves", () => {
  expect(NODE_RENDERER_READY).toBe(true);
});
