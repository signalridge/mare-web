import { afterEach, describe, expect, test } from "bun:test";
import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import {
  applyThemeToDocument,
  applyUnifiedPatch,
  BidiLabel,
  buildThemeStylesheet,
  CodeBlock,
  countDiffLines,
  DiffView,
  formatDurationMs,
  getDiffLineTexts,
  hexToOklch,
  Markdown,
  MareThemeProvider,
  NodeView,
  resolveThemeAppearance,
  resolveWireStyle,
  reverseUnifiedPatch,
  SearchHighlightProvider,
  SplitHighlightPath,
  splitBidiBalancedRuns,
  splitDualSearchHighlightSegments,
  stripBidiControls,
  type ThemeSnapshot,
  type WireNode,
} from "../src/index";
import goldenNodes from "../fixtures/nodes.json";
import goldenTheme from "../fixtures/theme-sample.json";

const cleanupFns: Array<() => void> = [];

afterEach(() => {
  for (const fn of cleanupFns.splice(0)) fn();
  document.body.innerHTML = "";
});

function mountNode(node: WireNode, opts?: { widthCols?: number }) {
  const root = document.createElement("div");
  document.body.appendChild(root);
  cleanupFns.push(render(() => <NodeView node={node} widthCols={opts?.widthCols} />, root));
  return root;
}

describe("NodeView golden fixture coverage (mare ui.node_to_wire)", () => {
  test("renders every golden fixture key without throwing", () => {
    const entries = Object.entries(goldenNodes as Record<string, WireNode>);
    expect(entries.length).toBeGreaterThanOrEqual(20);
    for (const [key, node] of entries) {
      const root = mountNode(node);
      expect(root.querySelector('[data-component="node-view"]')).not.toBeNull();
      expect(root.textContent?.length ?? 0, `fixture ${key}`).toBeGreaterThanOrEqual(0);
    }
  });

  test("renders span classes, safe links, wrapped filled lines, and CJK text", () => {
    const f = goldenNodes as Record<string, WireNode>;
    const linkRoot = mountNode(f.span_hl_link!);
    const anchor = linkRoot.querySelector("a");
    expect(anchor?.getAttribute("href")).toBe("https://example.com/docs");
    expect(anchor?.className).toContain("hl-MareAccent");

    const customRoot = mountNode(f.span_custom_colors!);
    const styled = customRoot.querySelector("span")!;
    expect(styled.style.color).toBeTruthy();
    expect(styled.style.backgroundColor).toBeTruthy();

    const lineRoot = mountNode(f.line_wrapped_filled!);
    expect(lineRoot.querySelector(".mare-node-line.wrap.filled")).not.toBeNull();
    expect(lineRoot.textContent).toContain("CJK宽度测试");

    const paraRoot = mountNode(f.paragraph_cjk!);
    expect(paraRoot.textContent).toContain("中文测试文本");
  });

  test("renders checklist, code, diffs, indent, gap, row, spinner, and frames", async () => {
    const f = goldenNodes as Record<string, WireNode>;
    const clRoot = mountNode(f.lines_checklist!);
    expect(clRoot.textContent).toContain("Completed task 完成");
    expect(clRoot.querySelectorAll(".hl-MareSuccess").length).toBeGreaterThan(0);

    const codeRoot = mountNode(f.code!);
    expect(codeRoot.textContent).toContain("local x = 42");

    const diff1 = mountNode(f.diff_old_new!);
    expect(diff1.textContent).toContain("+1 / -1");
    const diff2 = mountNode(f.diff_unified!);
    expect(diff2.textContent).toContain("+1 / -1");

    const indentRoot = mountNode(f.indent!);
    expect(indentRoot.querySelectorAll(".mare-node-indent-row").length).toBe(2);
    expect(indentRoot.textContent).toContain("Second line 中文");

    const gapRoot = mountNode(f.gap!);
    expect(gapRoot.querySelector('[data-node-type="gap"]')).not.toBeNull();

    const rowRoot = mountNode(f.row!);
    expect(rowRoot.querySelectorAll(".mare-node-row-cell").length).toBe(3);

    const spinnerRoot = mountNode(f.spinner!);
    expect(spinnerRoot.querySelector(".mare-spinner-glyph")).not.toBeNull();
    expect(spinnerRoot.textContent).toContain("Loading workspace…");

    const framesRoot = mountNode(f.frames!);
    expect(framesRoot.querySelector('[data-node-type="frames"]')?.textContent).toBeTruthy();
  });

  test("renders clip expansion, block chrome, list selection, responsive split, images, presented_markdown, and unknown fallback", async () => {
    const f = goldenNodes as Record<string, WireNode>;
    const clipRoot = mountNode(f.clip!);
    expect(clipRoot.textContent).toContain("… 2 more lines");
    expect(clipRoot.textContent).not.toContain("row 4");
    (clipRoot.querySelector(".mare-node-clip-toggle") as HTMLButtonElement).click();
    await Bun.sleep(5);
    expect(clipRoot.textContent).toContain("row 4");

    const blockRoot = mountNode(f.block!);
    expect(blockRoot.querySelector(".mare-node-block-title")?.textContent).toContain("Workflow");
    expect(blockRoot.querySelector(".mare-node-block-footer")?.textContent).toContain("1 of 2");

    const listRoot = mountNode(f.list!);
    const selected = listRoot.querySelector(".mare-node-list-item.selected");
    expect(selected?.textContent).toContain("项目 2");

    const wideSplit = mountNode(f.split!, { widthCols: 120 });
    expect(wideSplit.querySelector(".mare-node-split")?.classList.contains("stacked")).toBe(false);
    const narrowSplit = mountNode(f.split!, { widthCols: 60 });
    expect(narrowSplit.querySelector(".mare-node-split")?.classList.contains("stacked")).toBe(true);

    const imgDataRoot = mountNode(f.image_data!);
    expect(imgDataRoot.querySelector("img")?.getAttribute("src")).toContain("data:image/png;base64,");

    const imgResRoot = mountNode(f.image_resource_fallback!);
    expect(imgResRoot.querySelector("img")).toBeNull();
    expect(imgResRoot.textContent).toContain("[diagram placeholder]");

    const pmRoot = mountNode(f.presented_markdown!);
    expect(pmRoot.textContent).toContain("Diagram rendered");
    expect(pmRoot.querySelector('[data-component="presented-block"]')).not.toBeNull();

    const unknownWithChild = mountNode({ type: "future_widget", child: "fallback child" });
    expect(unknownWithChild.textContent).toContain("fallback child");

    const unknownBare = mountNode({ type: "future_leaf" });
    expect(unknownBare.textContent).toContain("future_leaf");
  });

  test("generates CSS variables/.hl-* rules from real ThemeSnapshot and updates rendered nodes on theme change", () => {
    const sampleTheme = goldenTheme as ThemeSnapshot;
    const css = buildThemeStylesheet(sampleTheme);
    expect(css).toContain("--mare-MareAccent-fg: #a0a4ff;");
    expect(css).toContain(".hl-MareAccent { color: var(--mare-MareAccent-fg); }");
    expect(css).toContain(".hl-MareBorderActive { color: var(--mare-MareBorderActive-fg); font-weight: 700; }");

    const f = goldenNodes as Record<string, WireNode>;
    const root = document.createElement("div");
    document.body.appendChild(root);
    cleanupFns.push(
      render(
        () => (
          <MareThemeProvider theme={sampleTheme}>
            <NodeView node={f.span_hl_link!} />
          </MareThemeProvider>
        ),
        root,
      ),
    );
    const styleEl = document.getElementById("mare-theme-styles") as HTMLStyleElement;
    expect(styleEl).not.toBeNull();
    expect(styleEl.textContent).toContain("#a0a4ff");
    expect(document.documentElement.dataset.mareAppearance).toBe("dark");
    expect(root.querySelector("a.hl-MareAccent")).not.toBeNull();

    const updatedTheme: ThemeSnapshot = {
      ...sampleTheme,
      revision: sampleTheme.revision + 1,
      appearance: "light",
      styles: {
        ...sampleTheme.styles,
        MareAccent: { fg: "#0969da", bold: true },
      },
    };
    applyThemeToDocument(updatedTheme);
    expect(document.documentElement.dataset.mareAppearance).toBe("light");
    expect(styleEl.textContent).toContain("--mare-MareAccent-fg: #0969da;");
    expect(styleEl.textContent).toContain("--accent: oklch(");
    expect(styleEl.textContent).toContain("color-mix(in oklch,");
    expect(hexToOklch("#a0a4ff")).toMatch(/^oklch\(/);

    // Light theme styles with terminal appearance="dark" (headless mare --web-listen) resolve to light
    const headlessLightTheme: ThemeSnapshot = {
      ...sampleTheme,
      revision: sampleTheme.revision + 2,
      active: "light",
      appearance: "dark",
      styles: {
        ...sampleTheme.styles,
        MareText: { fg: "#44475f" },
        MareCodeBlock: { bg: "#e5e7eb" },
        MareModeReadOnly: { fg: "#ffffff", bg: "#2f8a5c", bold: true },
      },
    };
    expect(resolveThemeAppearance(headlessLightTheme)).toBe("light");
  });

  test("renders raw checklist node and inline tokens inside tight markdown lists", () => {
    const checklistRoot = mountNode({
      type: "checklist",
      items: [
        { text: "Done task", done: true },
        { text: "Active task", active: true },
      ],
    } as WireNode);
    expect(checklistRoot.querySelector('[data-node-type="checklist"]')?.textContent).toContain("Done task");
    expect(checklistRoot.querySelector('[data-node-type="checklist"]')?.textContent).toContain("Completed:");
    expect(checklistRoot.querySelector('[data-node-type="checklist"]')?.textContent).toContain("In progress:");
    expect(checklistRoot.textContent).not.toContain("[unsupported node");

    const mdRoot = mountNode({
      type: "markdown",
      text: "- Budget: **42,800** tokens\n- Branch: `main`",
    });
    expect(mdRoot.querySelector("li strong")?.textContent).toBe("42,800");
    expect(mdRoot.querySelector("li code")?.textContent).toBe("main");
  });

  test("DiffView strips duplicate hunk markers and trailing blank newline row, and theme stylesheet scopes app tokens", () => {
    const diffRoot = mountNode({
      type: "diff",
      path: "src/app.ts",
      unified: "--- a/src/app.ts\n+++ b/src/app.ts\n@@ -1,2 +1,2 @@\n-old\n+new\n*** Update File: src/app.ts\n",
    });
    const lines = Array.from(diffRoot.querySelectorAll(".diff-line"));
    expect(lines.length).toBe(4);
    expect(lines[0]!.textContent).not.toContain("@@ @@");
    expect(lines[0]!.textContent).toContain("-1,2 +1,2");
    expect(lines[3]!.textContent).toContain("Update File: src/app.ts");
    expect(lines[3]!.textContent).not.toContain("* ***");

    const sampleTheme = goldenTheme as ThemeSnapshot;
    const css = buildThemeStylesheet(sampleTheme);
    expect(css).toContain(':where(:root[data-mare-appearance="dark"])');

    const { MareDim: _omitDim, ...partialStyles } = sampleTheme.styles;
    const partialCss = buildThemeStylesheet({ ...sampleTheme, styles: partialStyles });
    expect(partialCss).toContain("--text-dim: color-mix(in oklch,");
    expect(partialCss).not.toMatch(/--text-dim:[^;]*transparent/);
  });

  test("parseUnifiedDiff treats header prefixes as file headers only before @@ hunks", () => {
    const hrPatch = [
      "--- a/notes.md",
      "+++ b/notes.md",
      "@@ -1,3 +1,3 @@",
      "--- removed",
      "+++ added",
      "-- also removed",
      "++ also added",
      " ctx",
    ].join("\n");
    expect(countDiffLines({ unified: hrPatch })).toEqual({ adds: 2, dels: 2 });

    const rendered = mountNode({ type: "diff", path: "notes.md", unified: hrPatch });
    const added = Array.from(rendered.querySelectorAll(".diff-line.add"));
    const deleted = Array.from(rendered.querySelectorAll(".diff-line.del"));
    expect(added.length).toBe(2);
    expect(deleted.length).toBe(2);
  });

  test("binds reverse styles, Block borders, and node-renderer.css Strictly to CSS theme tokens (#20)", () => {
    const rev = resolveWireStyle({ reverse: true });
    expect(rev.style?.color).toBe("var(--mare-bg, var(--bg-app))");
    expect(rev.style?.["background-color"]).toBe("var(--mare-fg, var(--text, currentColor))");

    const sampleTheme = goldenTheme as ThemeSnapshot;
    const css = buildThemeStylesheet({
      ...sampleTheme,
      styles: {
        ...sampleTheme.styles,
        ReversedNoColors: { reverse: true },
      },
    });
    expect(css).toContain(".hl-ReversedNoColors { color: var(--mare-bg, var(--bg-app)); background-color: var(--mare-fg, var(--text)); }");
    expect(css).not.toMatch(/#0c0e13|#e6e9f0|#111318|#e6edf3|#283142/i);

    const blockEl = mountNode({ type: "block", child: "hello" }).querySelector(".mare-node-block") as HTMLElement | null;
    expect(blockEl).not.toBeNull();
    expect(blockEl!.getAttribute("style") ?? "").not.toContain("#283142");
  });

  test("exposes aria-expanded on ClipView toggle and role='region' on DiffView lines", async () => {
    const f = goldenNodes as Record<string, WireNode>;
    const clipRoot = mountNode(f.clip!);
    const toggle = clipRoot.querySelector(".mare-node-clip-toggle") as HTMLButtonElement;
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    toggle.click();
    await Bun.sleep(5);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");

    const diffRoot = mountNode(f.diff_unified!);
    const diffLines = diffRoot.querySelector(".diff-lines") as HTMLElement;
    expect(diffLines.getAttribute("role")).toBe("region");
    expect(diffLines.getAttribute("tabindex")).toBe("0");
  });

  test("#31: renders non-lines clipped container expansion, host omitted notice, bare arrays, list span rows, and elapsed nodes", async () => {
    // Height-clipped non-lines container + host-omitted notice
    const mdClipRoot = mountNode({
      type: "clip",
      max: 2,
      omitted: 12,
      child: { type: "markdown", text: "Line 1\n\nLine 2\n\nLine 3\n\nLine 4" },
    });
    const expandBtn = mdClipRoot.querySelector(".mare-node-clip-toggle") as HTMLButtonElement | null;
    expect(expandBtn).not.toBeNull();
    expect(expandBtn?.getAttribute("aria-expanded")).toBe("false");
    expect(mdClipRoot.querySelector(".mare-node-clip-omitted")?.textContent).toContain("12 output lines omitted");
    expect(mdClipRoot.querySelector(".mare-node-clip-box")?.classList.contains("expanded")).toBe(false);
    expandBtn!.click();
    await Bun.sleep(5);
    expect(expandBtn!.getAttribute("aria-expanded")).toBe("true");
    expect(mdClipRoot.querySelector(".mare-node-clip-box")?.classList.contains("expanded")).toBe(true);

    // Host-omitted lines only (nothing clipped locally -> no expand button pretending to expand absent lines)
    const omittedOnlyRoot = mountNode({
      type: "clip",
      max: 5,
      omitted: 1,
      child: { type: "lines", items: ["only line"] },
    });
    expect(omittedOnlyRoot.querySelector(".mare-node-clip-toggle")).toBeNull();
    expect(omittedOnlyRoot.querySelector(".mare-node-clip-omitted")?.textContent).toContain("1 output line omitted");

    // Bare untyped node arrays render as vertical lines, and List items accept horizontal span arrays
    const bareArrayRoot = mountNode([
      { type: "span", text: "First node" },
      "Second node",
    ] as unknown as WireNode);
    expect(bareArrayRoot.textContent).not.toContain("[unsupported node");
    expect(bareArrayRoot.textContent).toContain("First node");
    expect(bareArrayRoot.textContent).toContain("Second node");

    const listSpanRoot = mountNode({
      type: "list",
      selected: 1,
      items: [
        [{ text: "left ", style: "MareAccent" }, "right"],
        "plain item",
      ],
    } as WireNode);
    expect(listSpanRoot.textContent).not.toContain("[unsupported node");
    const firstRow = listSpanRoot.querySelector(".mare-node-list-item");
    expect(firstRow?.querySelector(".hl-MareAccent")?.textContent).toBe("left ");
    expect(firstRow?.textContent).toBe("left right");

    // Elapsed formatting + wire node (static & running)
    expect(formatDurationMs(42_000)).toBe("42s");
    expect(formatDurationMs(184_000)).toBe("3m04s");
    expect(formatDurationMs(3_900_000)).toBe("1h05m");

    const elapsedStopped = mountNode({ type: "elapsed", ms: 42_000, running: false });
    expect(elapsedStopped.querySelector('[data-node-type="elapsed"]')?.textContent).toBe("42s");
    expect(elapsedStopped.textContent).not.toContain("[unsupported node");

    const elapsedRunning = mountNode({ type: "elapsed", ms: 900, running: true });
    expect(elapsedRunning.querySelector('[data-node-type="elapsed"]')?.textContent).toBe("0s");
    await Bun.sleep(350);
    expect(["0s", "1s", "2s"]).toContain(
      elapsedRunning.querySelector('[data-node-type="elapsed"]')?.textContent ?? "",
    );
  });

  test("#27: preserves completed block DOM/focus during streaming Markdown, updates ref links, and passes nested renderers without offset collisions", async () => {
    const [text, setText] = createSignal(
      "# Fixed\n\nCompleted intro.\n\n```ts\nconst x = 1;\n```\n\n[guide][ref]\n\nTail",
    );
    const [streaming, setStreaming] = createSignal(true);
    const root = document.createElement("div");
    document.body.appendChild(root);
    cleanupFns.push(
      render(() => <Markdown text={text()} streaming={streaming()} />, root),
    );

    const headingEl = root.querySelector("h1");
    const codeCardEl = root.querySelector('[data-component="code-block"]');
    const copyBtn = codeCardEl?.querySelector("button") as HTMLButtonElement | null;
    expect(headingEl).not.toBeNull();
    expect(codeCardEl).not.toBeNull();
    expect(copyBtn).not.toBeNull();
    copyBtn!.focus();
    expect(document.activeElement).toBe(copyBtn);

    // Stream past the 80ms throttle window; completed blocks + Copy focus stay identical
    for (let i = 0; i < 4; i += 1) {
      await Bun.sleep(90);
      setText(`${text()}${i}`);
    }
    expect(root.querySelector("h1")).toBe(headingEl);
    expect(root.querySelector('[data-component="code-block"]')).toBe(codeCardEl);
    expect(document.activeElement).toBe(copyBtn);

    // Late reference link resolution updates paragraph AST even though raw "[guide][ref]" stayed same
    expect(root.querySelector('a[href="https://example.com/guide"]')).toBeNull();
    setStreaming(false);
    setText(`${text()}\n\n[ref]: https://example.com/guide`);
    expect(root.querySelector('a[href="https://example.com/guide"]')?.textContent).toBe("guide");
    expect(root.querySelector("h1")).toBe(headingEl);

    // Nested blockquote/list forward custom renderCodeBlock and guard root presentedBlocks offset collisions
    const nestedSource = [
      "```root",
      "top",
      "```",
      "",
      "> ~~~mermaid",
      "> graph TD;",
      "> ~~~",
      "",
      "- item",
      "  ~~~mermaid",
      "  sequenceDiagram",
      "  ~~~",
    ].join("\n");
    const customHits: string[] = [];
    const nestedRoot = document.createElement("div");
    document.body.appendChild(nestedRoot);
    cleanupFns.push(
      render(
        () => (
          <Markdown
            text={nestedSource}
            presentedBlocks={[{ start: 0, end: 18, node: { type: "span", text: "TOP-PRESENTED" } }]}
            renderNode={(n) => <NodeView node={n} />}
            renderCodeBlock={(code, lang) => {
              if (lang === "mermaid") {
                customHits.push(code.trim());
                return <div data-custom-mermaid={code.trim()} />;
              }
              return undefined;
            }}
          />
        ),
        nestedRoot,
      ),
    );
    expect(nestedRoot.querySelectorAll('[data-component="presented-block"]').length).toBe(1);
    expect(nestedRoot.textContent).toContain("TOP-PRESENTED");
    expect(nestedRoot.querySelectorAll("blockquote [data-custom-mermaid]").length).toBe(1);
    expect(nestedRoot.querySelectorAll("li [data-custom-mermaid]").length).toBe(1);
    expect(customHits).toEqual(["graph TD;", "sequenceDiagram"]);
  });

  test("#68 & #90: isolates and terminates unterminated U+202E bidi overrides in Markdown, spans, and DiffView", () => {
    expect(stripBidiControls("report\u202efdp.sh")).toBe("reportfdp.sh");
    expect(splitBidiBalancedRuns("Normal \u202espoofed\nNext line")).toEqual([
      { text: "Normal ", isolated: false },
      { text: "\u202espoofed\u202c", isolated: true },
      { text: "\nNext line", isolated: false },
    ]);

    const mdRoot = document.createElement("div");
    document.body.appendChild(mdRoot);
    cleanupFns.push(
      render(
        () => (
          <Markdown
            text={"Normal prefix \u202espoofed reversed tail\nStill in same or next paragraph.\n\n**Bold \u202eoverride** normal tail"}
          />
        ),
        mdRoot,
      ),
    );
    const paragraphs = Array.from(mdRoot.querySelectorAll(".md-root p"));
    expect(paragraphs.length).toBe(2);
    const bdis = Array.from(paragraphs[0]!.querySelectorAll("bdi"));
    expect(bdis.length).toBe(1);
    expect(bdis[0]!.textContent).toBe("\u202espoofed reversed tail\u202c");
    expect(paragraphs[0]!.textContent).toContain("\nStill in same or next paragraph.");
    expect(paragraphs[1]!.querySelector("strong bdi")?.textContent).toBe("\u202eoverride\u202c");

    const spanRoot = mountNode({
      type: "paragraph",
      spans: ["Prefix ", "\u202etail"],
    });
    expect(spanRoot.querySelector("bdi")?.textContent).toBe("\u202etail\u202c");

    const diffRoot = mountNode({
      type: "diff",
      path: "report\u202efdp.sh",
      unified: "--- a/f\n+++ b/f\n@@ -1,1 +1,1 @@\n-old \u202eabc\n+new line\n",
    });
    const headerBdi = diffRoot.querySelector(".diff-header bdi");
    expect(headerBdi?.textContent).toBe("reportfdp.sh");
    expect(diffRoot.querySelector(".diff-line.del bdi")?.textContent).toBe("\u202eabc\u202c");
  });

  test("#69: renders ~150 KB Markdown message without retaining token/signal graphs", () => {
    const sections: string[] = [];
    let bytes = 0;
    let idx = 0;
    while (bytes < 152_000) {
      const chunk = `## Heading ${idx}\n\n- Item **bold ${idx}** with \`code_${idx}\` and [link](https://example.com/${idx}) and *italic ${idx}*\n- Second bullet ${idx} with more prose content for realistic Markdown size.\n\n`;
      sections.push(chunk);
      bytes += chunk.length;
      idx += 1;
    }
    const largeDoc = sections.join("");
    expect(largeDoc.length).toBeGreaterThan(150_000);

    const root = document.createElement("div");
    document.body.appendChild(root);
    const t0 = performance.now();
    cleanupFns.push(render(() => <Markdown text={largeDoc} streaming={false} />, root));
    const elapsedMs = performance.now() - t0;

    expect(root.querySelectorAll("h2").length).toBe(idx);
    expect(root.querySelectorAll("li").length).toBe(idx * 2);
    expect(root.querySelectorAll("code.md-inline-code").length).toBe(idx);
    expect(elapsedMs).toBeLessThan(2000);
  });

  test("nested list and blockquote code/mermaid blocks unset defer when streaming completes or appearance changes", async () => {
    const mdDoc1 = [
      "- Step 1:",
      "",
      "  ```mermaid",
      "  graph TD; A-->B;",
      "  ```",
      "",
      "> ```ts",
      "> const x: number = 1;",
      "> ```",
    ].join("\n");
    const [text, setText] = createSignal(mdDoc1);
    const [streaming, setStreaming] = createSignal(true);
    const [appearance, setAppearance] = createSignal<"dark" | "light">("dark");

    const root = document.createElement("div");
    document.body.appendChild(root);
    cleanupFns.push(
      render(
        () => (
          <Markdown
            text={text()}
            streaming={streaming()}
            appearance={appearance()}
            renderCodeBlock={(code, lang, defer) => (
              <div
                data-custom-code="true"
                data-lang={lang ?? ""}
                data-defer={String(defer)}
                data-len={String(code.length)}
              />
            )}
          />
        ),
        root,
      ),
    );
    await Bun.sleep(10);

    // During streaming: first list item is non-trailing (defer=false), trailing blockquote code has defer=true
    let slots = Array.from(root.querySelectorAll('[data-custom-code="true"]'));
    expect(slots.length).toBe(2);
    expect(slots[1]!.getAttribute("data-defer")).toBe("true");

    // Appending a second list item stops item 1's fenced code from being trailing if list is trailing,
    // and flipping streaming -> false MUST flush defer=false on nested blockquote/list code without text change.
    setStreaming(false);
    await Bun.sleep(10);
    slots = Array.from(root.querySelectorAll('[data-custom-code="true"]'));
    expect(slots.every((el) => el.getAttribute("data-defer") === "false")).toBe(true);

    // Stream a list whose trailing item has nested mermaid code, then verify:
    // (a) appending a second item flips item 1 from isTrailing: true -> false while still streaming
    // (b) finishing streaming (true -> false) flips any remaining trailing item to defer=false
    const listOnlyMermaid = "- Only item:\n\n  ```mermaid\n  graph LR; X-->Y;\n  ```";
    const mRoot = document.createElement("div");
    document.body.appendChild(mRoot);
    const [mText, setMText] = createSignal(listOnlyMermaid);
    cleanupFns.push(
      render(
        () => (
          <Markdown
            text={mText()}
            streaming={true}
            renderCodeBlock={(code, lang, defer) => (
              <div data-custom-code="true" data-lang={lang ?? ""} data-defer={String(defer)} data-len={String(code.length)} />
            )}
          />
        ),
        mRoot,
      ),
    );
    await Bun.sleep(10);
    expect(mRoot.querySelector('[data-custom-code="true"]')?.getAttribute("data-defer")).toBe("true");

    // Append second item while streaming -> first item is no longer trailing so defer flips to "false"
    setMText(`${listOnlyMermaid}\n- Second item`);
    await Bun.sleep(100);
    expect(mRoot.querySelector('[data-custom-code="true"]')?.getAttribute("data-defer")).toBe("false");

    // Mount fresh trailing list-mermaid and end streaming without modifying text
    const mRoot2 = document.createElement("div");
    document.body.appendChild(mRoot2);
    const [mStream2, setMStream2] = createSignal(true);
    cleanupFns.push(
      render(
        () => (
          <Markdown
            text={listOnlyMermaid}
            streaming={mStream2()}
            renderCodeBlock={(code, lang, defer) => (
              <div data-custom-code="true" data-lang={lang ?? ""} data-defer={String(defer)} data-len={String(code.length)} />
            )}
          />
        ),
        mRoot2,
      ),
    );
    await Bun.sleep(10);
    expect(mRoot2.querySelector('[data-custom-code="true"]')?.getAttribute("data-defer")).toBe("true");
    setMStream2(false);
    await Bun.sleep(10);
    expect(mRoot2.querySelector('[data-custom-code="true"]')?.getAttribute("data-defer")).toBe("false");

    // Non-streaming appearance toggle propagates into nested list & blockquote code blocks
    const bothRoot = document.createElement("div");
    document.body.appendChild(bothRoot);
    const [app2, setApp2] = createSignal<"dark" | "light">("dark");
    cleanupFns.push(
      render(() => <Markdown text={mdDoc1} streaming={false} appearance={app2()} />, bothRoot),
    );
    await Bun.sleep(40);
    const listPreBefore = bothRoot.querySelector("li pre.shiki") ?? bothRoot.querySelector("li pre");
    const bqPreBefore = bothRoot.querySelector("blockquote pre.shiki") ?? bothRoot.querySelector("blockquote pre");
    expect(listPreBefore?.textContent).toContain("graph TD");
    expect(bqPreBefore?.textContent).toContain("const x");
    const htmlDark = bothRoot.innerHTML;

    setApp2("light");
    await Bun.sleep(50);
    // Shiki re-highlights code blocks inside list & blockquote cleanly under light appearance
    expect(bothRoot.innerHTML).not.toBe(htmlDark);
  });

  test("W1-v2 follow-up: flushes nested blockquote and list containers when presentedBlocks clears to empty", async () => {
    const mdNested = [
      "> ```txt",
      "> bq-code",
      "> ```",
      "",
      "- ```txt",
      "  list-code",
      "  ```",
    ].join("\n");
    const bqStart = mdNested.indexOf("```txt");
    const listStart = mdNested.indexOf("```txt", bqStart + 1);
    const [presented, setPresented] = createSignal<Array<{ start: number; node: any }>>([
      { start: bqStart, node: { type: "span", text: "REPLACED-BQ" } },
      { start: listStart, node: { type: "span", text: "REPLACED-LIST" } },
    ]);
    const root = document.createElement("div");
    document.body.appendChild(root);
    cleanupFns.push(
      render(
        () => (
          <Markdown
            text={mdNested}
            streaming={false}
            presentedBlocks={presented()}
            renderNode={(n) => <NodeView node={n} />}
          />
        ),
        root,
      ),
    );
    await Bun.sleep(10);
    expect(root.querySelector("blockquote")?.textContent).toContain("REPLACED-BQ");
    expect(root.querySelector("li")?.textContent).toContain("REPLACED-LIST");
    expect(root.querySelectorAll('[data-component="presented-block"]').length).toBe(2);

    // Clearing presentedBlocks from non-empty to [] must flush nested containers and restore code blocks
    setPresented([]);
    await Bun.sleep(10);
    expect(root.querySelectorAll('[data-component="presented-block"]').length).toBe(0);
    expect(root.querySelector("blockquote pre")?.textContent).toContain("bq-code");
    expect(root.querySelector("li pre")?.textContent).toContain("list-code");
  });

  test("W3 (#67, #71, #86, #89, #98): inline search marks, applyUnifiedPatch, WCAG AA theme contrast, scrollable codeBlock focus, streaming table guard, and DiffView header structure", async () => {
    // #67: SearchHighlightProvider highlights inside Markdown and BidiLabel
    const [q, setQ] = createSignal("alpha");
    const root = document.createElement("div");
    document.body.appendChild(root);
    cleanupFns.push(
      render(
        () => (
          <SearchHighlightProvider query={q}>
            <div>
              <BidiLabel text={"Run alpha check\u202e"} />
              <Markdown text={"Paragraph with Alpha token."} streaming={false} renderNode={(n) => <NodeView node={n} />} />
            </div>
          </SearchHighlightProvider>
        ),
        root,
      ),
    );
    await Bun.sleep(15);
    expect(root.querySelectorAll("mark.search-highlight").length).toBeGreaterThanOrEqual(2);
    setQ("token");
    await Bun.sleep(15);
    const marks = Array.from(root.querySelectorAll("mark.search-highlight"));
    expect(marks.length).toBe(1);
    expect(marks[0]?.textContent?.toLowerCase()).toBe("token");

    // #71: applyUnifiedPatch replays standard hunks accurately
    const patched = applyUnifiedPatch(
      "one\ntwo\nthree\n",
      "--- a/f.txt\n+++ b/f.txt\n@@ -1,3 +1,3 @@\n one\n-two\n+TWO\n three\n",
    );
    expect(patched).toBe("one\nTWO\nthree\n");

    // #86: buildThemeStylesheet enforces WCAG AA contrast on MareDim/MareMuted in dark & light themes
    const darkLowCss = buildThemeStylesheet({
      appearance: "dark",
      revision: 1,
      styles: {
        MareCodeBlock: { bg: "#0b0b0d" },
        MareDim: { fg: "#303038" },
        MareMuted: { fg: "#454550" },
      },
    });
    expect(darkLowCss).not.toContain("--mare-dim: #303038");
    const lightLowCss = buildThemeStylesheet({
      appearance: "light",
      revision: 2,
      styles: {
        MareCodeBlock: { bg: "#ffffff" },
        MareDim: { fg: "#cccccc" },
        MareMuted: { fg: "#aaaaaa" },
      },
    });
    expect(lightLowCss).not.toContain("--mare-dim: #cccccc");

    // #89 item 2: overflowing CodeBlock <pre> gets tabIndex=0 and aria-label
    const cbRoot = document.createElement("div");
    document.body.appendChild(cbRoot);
    cleanupFns.push(render(() => <CodeBlock code={"const x = 1; " + "y".repeat(200)} lang="ts" />, cbRoot));
    const pre = cbRoot.querySelector("pre") as HTMLPreElement;
    Object.defineProperty(pre, "scrollWidth", { value: 1200, configurable: true });
    Object.defineProperty(pre, "clientWidth", { value: 320, configurable: true });
    window.dispatchEvent(new Event("resize"));
    await Bun.sleep(15);
    expect(pre.getAttribute("tabindex")).toBe("0");
    expect(pre.getAttribute("aria-label")).toBe("ts block");

    // #89 item 4: incomplete trailing |---| separator suppressed mid-stream, rendered cleanly on completion
    const [streaming, setStreaming] = createSignal(true);
    const mdRoot = document.createElement("div");
    document.body.appendChild(mdRoot);
    cleanupFns.push(
      render(
        () => (
          <Markdown
            text={"| ColA | ColB |\n|---|---|\n| 1 | 2 |".slice(0, streaming() ? 21 : undefined)}
            streaming={streaming()}
            renderNode={(n) => <NodeView node={n} />}
          />
        ),
        mdRoot,
      ),
    );
    await Bun.sleep(15);
    expect(mdRoot.textContent).not.toContain("|---|");
    expect(mdRoot.textContent).not.toContain("---");
    setStreaming(false);
    await Bun.sleep(15);
    expect(mdRoot.querySelector("table")).not.toBeNull();

    // #98: DiffView renders .diff-header-path (.diff-header-dir + .diff-header-file) + .diff-header-meta
    const diffRoot = document.createElement("div");
    document.body.appendChild(diffRoot);
    cleanupFns.push(
      render(
        () => <DiffView unified={"@@ -1,1 +1,1 @@\n-a\n+b\n"} path="very/deep/nested/file.ts" />,
        diffRoot,
      ),
    );
    await Bun.sleep(10);
    expect(diffRoot.querySelector(".diff-header-path")?.getAttribute("title")).toBe("very/deep/nested/file.ts");
    expect(diffRoot.querySelector(".diff-header-dir")?.textContent).toBe("very/deep/nested/");
    expect(diffRoot.querySelector(".diff-header-file")?.textContent).toBe("file.ts");
    expect(diffRoot.querySelector(".diff-header-meta")?.textContent).toContain("+1");

    // #67: getDiffLineTexts extracts exact rendered DiffView line texts
    expect(
      getDiffLineTexts({
        path: "demo.txt",
        oldText: "old line",
        newText: "editUniqueNeedle and editUniqueNeedle",
      }),
    ).toContain("editUniqueNeedle and editUniqueNeedle");

    // #86: buildThemeStylesheet clamps low-contrast semantic tokens in both dark & light themes
    const darkHoverSafeCss = buildThemeStylesheet({
      appearance: "dark",
      revision: 3,
      styles: {
        MareCodeBlock: { bg: "#1a1b26" },
        MareDim: { fg: "#6b7089" },
        MareWarning: { fg: "#7a5c22" },
      },
    });
    expect(darkHoverSafeCss).not.toContain("--mare-MareDim-fg: #6b7089;\n  --text-dim: oklch(0.55");
    expect(darkHoverSafeCss).toContain("--text-dim:");
    const lightSemanticSafeCss = buildThemeStylesheet({
      appearance: "light",
      revision: 4,
      styles: {
        MareCodeBlock: { bg: "#ffffff" },
        MareWarning: { fg: "#d97706" },
        MareInfo: { fg: "#3b82f6" },
      },
    });
    expect(lightSemanticSafeCss).not.toContain("--warning: oklch(0.68");
  });

  test("#67: CodeBlock highlights multi-token Shiki matches while preserving inner syntax token colors", async () => {
    const [q, setQ] = createSignal("export const a");
    const root = document.createElement("div");
    document.body.appendChild(root);
    cleanupFns.push(
      render(
        () => (
          <SearchHighlightProvider query={q}>
            <CodeBlock code="export const a = 1;" lang="ts" appearance="dark" />
          </SearchHighlightProvider>
        ),
        root,
      ),
    );

    // Wait for async Shiki tokenization to complete (produces colored spans inside <code>)
    const deadline = Date.now() + 4000;
    while (Date.now() < deadline) {
      if (root.querySelectorAll("code span[style]").length >= 3) break;
      await Bun.sleep(25);
    }
    expect(root.querySelectorAll("code span[style]").length).toBeGreaterThanOrEqual(3);

    const marks1 = Array.from(root.querySelectorAll("mark.search-highlight"));
    expect(marks1.length).toBe(1);
    expect(marks1[0]?.textContent).toBe("export const a");
    expect(marks1[0]?.querySelectorAll("span[style]").length).toBeGreaterThanOrEqual(2);

    setQ("A = 1");
    await Bun.sleep(20);
    const marks2 = Array.from(root.querySelectorAll("mark.search-highlight"));
    expect(marks2.length).toBe(1);
    expect(marks2[0]?.textContent).toBe("a = 1");
    expect(marks2[0]?.querySelectorAll("span[style]").length).toBeGreaterThanOrEqual(2);
  });

  test("#66 & #67: SplitHighlightPath and DiffView highlight matches spanning dir/file boundary", async () => {
    const segs = splitDualSearchHighlightSegments("ab/a", "b.ts", "ab");
    expect(segs.dirSegments).toEqual([
      { text: "ab", matched: true },
      { text: "/", matched: false },
      { text: "a", matched: true, splitRole: "start" },
    ]);
    expect(segs.fileSegments).toEqual([
      { text: "b", matched: true, splitRole: "cont" },
      { text: ".ts", matched: false },
    ]);

    const root = document.createElement("div");
    document.body.appendChild(root);
    cleanupFns.push(
      render(
        () => (
          <SearchHighlightProvider query="src/existing.ts">
            <DiffView
              path="src/existing.ts"
              unified={"--- a/src/existing.ts\n+++ b/src/existing.ts\n@@ -1,1 +1,1 @@\n-old\n+new\n"}
            />
          </SearchHighlightProvider>
        ),
        root,
      ),
    );
    await Bun.sleep(10);
    const dirMark = root.querySelector(".diff-header-dir mark.search-highlight");
    const fileMark = root.querySelector(".diff-header-file mark.search-highlight.search-highlight-cont");
    expect(dirMark?.textContent).toBe("src/");
    expect(dirMark?.getAttribute("data-split-hl")).toBe("start");
    expect(fileMark?.textContent).toBe("existing.ts");
    expect(fileMark?.getAttribute("data-split-hl")).toBe("cont");

    const splitRoot = document.createElement("div");
    document.body.appendChild(splitRoot);
    cleanupFns.push(
      render(
        () => (
          <SplitHighlightPath
            dir="Edit(src/"
            file="existing.ts)"
            dirClass="change-path-dir"
            fileClass="change-path-file"
            highlightQuery="src/existing.ts"
          />
        ),
        splitRoot,
      ),
    );
    await Bun.sleep(10);
    expect(splitRoot.querySelector(".change-path-dir mark")?.textContent).toBe("src/");
    expect(splitRoot.querySelector(".change-path-file mark.search-highlight-cont")?.textContent).toBe(
      "existing.ts",
    );

    const prefixSplitRoot = document.createElement("div");
    document.body.appendChild(prefixSplitRoot);
    cleanupFns.push(
      render(
        () => (
          <SplitHighlightPath
            prefix="Write("
            dir="src/"
            file="existing.ts)"
            prefixClass="change-path-prefix"
            dirClass="change-path-dir"
            fileClass="change-path-file"
            highlightQuery="Write(src/existing.ts)"
          />
        ),
        prefixSplitRoot,
      ),
    );
    await Bun.sleep(10);
    expect(prefixSplitRoot.querySelector(".change-path-prefix mark")?.textContent).toBe("Write(");
    expect(
      prefixSplitRoot.querySelector('.change-path-prefix mark[data-split-hl="start"]')?.textContent,
    ).toBe("Write(");
    expect(
      prefixSplitRoot.querySelector('.change-path-dir mark.search-highlight-cont[data-split-hl="cont"]')
        ?.textContent,
    ).toBe("src/");
    expect(
      prefixSplitRoot.querySelector('.change-path-file mark.search-highlight-cont[data-split-hl="cont"]')
        ?.textContent,
    ).toBe("existing.ts)");

    const patch = "--- a/f.ts\n+++ b/f.ts\n@@ -1,3 +1,4 @@\n a\n-b\n+B\n c\n+d\n";
    expect(reverseUnifiedPatch("a\nB\nc\nd\n", patch)).toBe("a\nb\nc\n");
    expect(reverseUnifiedPatch("completely-different", patch)).toBeNull();
    expect(reverseUnifiedPatch("a\nB\nc\n", "")).toBeNull();
  });
});
