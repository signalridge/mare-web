import { afterEach, describe, expect, test } from "bun:test";
import { render } from "solid-js/web";
import { NodeView, type CodeBlockRenderer } from "../src/index";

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

const hook: CodeBlockRenderer = (code, lang) =>
  lang === "mermaid" ? <div class="hooked-diagram">{code}</div> : undefined;

describe("NodeView renderCodeBlock (#156)", () => {
  test("forwards the hook into presented_markdown fences and code nodes, keeping the default otherwise", () => {
    const text = "```mermaid\ngraph LR\n```\n\n```ts\nconst a = 1;\n```";
    const root = mount(() => (
      <NodeView
        renderCodeBlock={hook}
        node={[
          { type: "presented_markdown", text, blocks: [] },
          { type: "code", code: "flowchart TD", lang: "mermaid" },
        ]}
      />
    ));
    const hooked = Array.from(root.querySelectorAll(".hooked-diagram")).map((el) => el.textContent?.trim());
    expect(hooked).toEqual(["graph LR", "flowchart TD"]);
    expect(root.textContent).toContain("const a = 1;");
  });

  test("without a hook, mermaid fences render as plain code blocks", () => {
    const root = mount(() => <NodeView node={{ type: "code", code: "flowchart TD", lang: "mermaid" }} />);
    expect(root.querySelector(".hooked-diagram")).toBeNull();
    expect(root.textContent).toContain("flowchart TD");
  });
});
