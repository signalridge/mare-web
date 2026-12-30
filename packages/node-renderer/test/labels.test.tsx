import { afterEach, describe, expect, test } from "bun:test";
import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import {
  DIFF_PREVIEW_LINES,
  DiffView,
  Markdown,
  NodeRendererLabelsProvider,
  NodeView,
  type NodeRendererLabels,
} from "../src/index";

const cleanupFns: Array<() => void> = [];

afterEach(() => {
  for (const fn of cleanupFns.splice(0)) fn();
  document.body.innerHTML = "";
});

function mount(ui: () => any): HTMLDivElement {
  const root = document.createElement("div");
  document.body.appendChild(root);
  cleanupFns.push(render(ui, root));
  return root;
}

describe("node-renderer labels prop & context", () => {
  test("uses English defaults when no labels are given and applies custom labels when provided", () => {
    const defaultRoot = mount(() => (
      <NodeView
        node={{
          type: "clip",
          max: 2,
          omitted: 1,
          child: ["a", "b", "c"],
        }}
      />
    ));
    expect(defaultRoot.querySelector(".mare-node-clip-toggle")?.textContent).toBe("… 1 more line");
    expect(defaultRoot.querySelector(".mare-node-clip-omitted")?.textContent).toBe(
      "… 1 output line omitted",
    );

    const customRoot = mount(() => (
      <NodeView
        labels={{
          moreLinesOne: "另 {count} 行",
          omittedLinesOne: "省略 {count} 行",
          unsupportedNode: "[不支持: {type}]",
        }}
        node={[
          { type: "clip", max: 2, omitted: 1, child: ["a", "b", "c"] },
          { type: "mystery_widget" },
        ]}
      />
    ));
    expect(customRoot.querySelector(".mare-node-clip-toggle")?.textContent).toBe("另 1 行");
    expect(customRoot.querySelector(".mare-node-clip-omitted")?.textContent).toBe("省略 1 行");
    expect(customRoot.querySelector(".mare-node-unknown")?.textContent).toBe("[不支持: mystery_widget]");

    const longUnified =
      "--- a/f.ts\n+++ b/f.ts\n@@ -1,1 +1," +
      (DIFF_PREVIEW_LINES + 5) +
      " @@\n" +
      Array.from({ length: DIFF_PREVIEW_LINES + 5 }, (_, i) => `+line ${i}`).join("\n");
    const diffRoot = mount(() => (
      <DiffView
        unified={longUnified}
        path="f.ts"
        onFullDiffViewed={() => {}}
        labels={{
          markReviewed: "確認済みにする",
          diffLinesAria: "{path} の差分行",
          showAllLines: "全 {total} 行を表示（他 {more} 行）",
        }}
      />
    ));
    expect(diffRoot.querySelector(".diff-header button")?.textContent).toBe("確認済みにする");
    expect(diffRoot.querySelector(".diff-lines")?.getAttribute("aria-label")).toBe("f.ts の差分行");
    expect(diffRoot.querySelector(".diff-show-all")?.textContent).toBe(
      `全 ${DIFF_PREVIEW_LINES + 6} 行を表示（他 6 行）`,
    );
  });

  test("updating labels does not recreate Markdown paragraph or CodeBlock DOM nodes", async () => {
    const [labels, setLabels] = createSignal<Partial<NodeRendererLabels>>({
      copy: "Copy",
      copied: "Copied",
    });

    const doc = "First paragraph.\n\n```ts\nconst answer = 42;\n```\n\nLast paragraph.";
    const root = mount(() => (
      <NodeRendererLabelsProvider labels={labels}>
        <Markdown text={doc} />
      </NodeRendererLabelsProvider>
    ));

    await Bun.sleep(20);
    const firstP = root.querySelector("p");
    const preEl = root.querySelector("pre");
    const codeEl = root.querySelector("code");
    const btn = root.querySelector<HTMLButtonElement>(".code-block-header button")!;
    expect(btn.textContent).toBe("Copy");

    setLabels({ copy: "复制", copied: "已复制" });
    await Bun.sleep(10);

    expect(btn.textContent).toBe("复制");
    expect(root.querySelector("p")).toBe(firstP);
    expect(root.querySelector("pre")).toBe(preEl);
    expect(root.querySelector("code")).toBe(codeEl);
  });
});
