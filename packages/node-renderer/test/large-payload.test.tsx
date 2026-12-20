import { afterEach, describe, expect, test } from "bun:test";
import { render } from "solid-js/web";
import { SearchHighlightProvider } from "../src/BidiText";
import {
  MAX_HIGHLIGHT_CODE_CHARS,
  MAX_HIGHLIGHT_CODE_LINES,
  highlightCodeTokens,
} from "../src/core/highlight";
import {
  countDiffLines,
  DIFF_PREVIEW_LINES,
  DiffView,
  getDiffLineTexts,
} from "../src/DiffView";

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

const nextFrame = () =>
  new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

function bigDiff(lines: number): string {
  return [
    "--- a/big.ts",
    "+++ b/big.ts",
    `@@ -0,0 +1,${lines} @@`,
    ...Array.from({ length: lines }, (_, i) => `+line ${i}`),
  ].join("\n");
}

/** Make `.diff-lines` report that its rendered rows fit without scrolling. */
function fitInViewport(el: HTMLElement) {
  Object.defineProperty(el, "clientHeight", { value: 400, configurable: true });
  Object.defineProperty(el, "scrollHeight", { value: 400, configurable: true });
}

describe("Shiki highlight caps (#153)", () => {
  test("oversized code falls back to plain lines without tokenizing", async () => {
    const tooLong = `const a = 1;\n${"x".repeat(MAX_HIGHLIGHT_CODE_CHARS)}`;
    const byChars = await highlightCodeTokens(tooLong, "typescript");
    expect(byChars).toEqual([
      [{ content: "const a = 1;", offset: 0 }],
      [{ content: "x".repeat(MAX_HIGHLIGHT_CODE_CHARS), offset: 0 }],
    ]);

    const manyLines = Array.from(
      { length: MAX_HIGHLIGHT_CODE_LINES + 1 },
      () => "a",
    ).join("\n");
    const byLines = await highlightCodeTokens(manyLines, "typescript");
    expect(byLines).toHaveLength(MAX_HIGHLIGHT_CODE_LINES + 1);
    expect(
      byLines.every(
        (line) => line.length === 1 && line[0]!.color === undefined,
      ),
    ).toBe(true);
  });
});

describe("DiffView large diffs (#153)", () => {
  test("renders a bounded preview with a Show all toggle and keeps stats/search over the full diff", async () => {
    const unified = bigDiff(DIFF_PREVIEW_LINES + 250);
    const root = mount(() => <DiffView unified={unified} path="big.ts" />);
    await nextFrame();
    // hunk row + preview
    expect(root.querySelectorAll(".diff-line")).toHaveLength(
      DIFF_PREVIEW_LINES,
    );
    expect(root.querySelector(".diff-header-meta")?.textContent).toContain(
      `+${DIFF_PREVIEW_LINES + 250} / -0`,
    );
    expect(countDiffLines({ unified })).toEqual({
      adds: DIFF_PREVIEW_LINES + 250,
      dels: 0,
    });
    expect(getDiffLineTexts({ unified })).toHaveLength(
      DIFF_PREVIEW_LINES + 251,
    );

    const showAll = root.querySelector(".diff-show-all") as HTMLButtonElement;
    expect(showAll.textContent).toContain(
      `Show all ${DIFF_PREVIEW_LINES + 251} lines`,
    );
    showAll.click();
    await nextFrame();
    expect(root.querySelectorAll(".diff-line")).toHaveLength(
      DIFF_PREVIEW_LINES + 251,
    );
    expect(root.querySelector(".diff-show-all")).toBeNull();
  });

  test("a truncated preview never satisfies the onFullDiffViewed review gate by scrolling", async () => {
    let viewed = 0;
    const root = mount(() => (
      <DiffView
        unified={bigDiff(DIFF_PREVIEW_LINES * 2)}
        path="big.ts"
        onFullDiffViewed={() => (viewed += 1)}
      />
    ));
    const linesEl = root.querySelector(".diff-lines") as HTMLElement;
    fitInViewport(linesEl);
    await nextFrame();
    linesEl.dispatchEvent(new Event("scroll"));
    await nextFrame();
    expect(viewed).toBe(0);
    expect(
      Array.from(root.querySelectorAll("button")).some(
        (b) => b.textContent?.trim() === "Mark reviewed",
      ),
    ).toBe(true);

    // Once every line is rendered, reaching the end counts as viewing the full diff.
    (root.querySelector(".diff-show-all") as HTMLButtonElement).click();
    await nextFrame();
    await nextFrame();
    expect(viewed).toBe(1);
  });

  test("Mark reviewed stays an explicit escape hatch while truncated", async () => {
    let viewed = 0;
    const root = mount(() => (
      <DiffView
        unified={bigDiff(DIFF_PREVIEW_LINES * 2)}
        path="big.ts"
        onFullDiffViewed={() => (viewed += 1)}
      />
    ));
    await nextFrame();
    const mark = Array.from(root.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "Mark reviewed",
    );
    mark!.click();
    expect(viewed).toBe(1);
    expect(root.querySelectorAll(".diff-line")).toHaveLength(
      DIFF_PREVIEW_LINES,
    );
  });
});

describe("DiffView search expansion vs review gate (#153 review)", () => {
  test("a search match past the preview never expands or reviews a review-gated diff", async () => {
    let viewed = 0;
    const unified = bigDiff(DIFF_PREVIEW_LINES + 50);
    const root = mount(() => (
      <SearchHighlightProvider query={`line ${DIFF_PREVIEW_LINES + 20}`}>
        <DiffView unified={unified} path="big.ts" onFullDiffViewed={() => (viewed += 1)} />
        <div class="ungated">
          <DiffView unified={unified} path="big.ts" />
        </div>
      </SearchHighlightProvider>
    ));
    const gatedLines = root.querySelector(".diff-lines") as HTMLElement;
    fitInViewport(gatedLines);
    await nextFrame();
    gatedLines.dispatchEvent(new Event("scroll"));
    await nextFrame();
    expect(gatedLines.querySelectorAll(".diff-line")).toHaveLength(DIFF_PREVIEW_LINES);
    expect(viewed).toBe(0);
    // the same diff without a review gate expands to show the match
    expect(root.querySelectorAll(".ungated .diff-line").length).toBe(DIFF_PREVIEW_LINES + 51);
  });
});
