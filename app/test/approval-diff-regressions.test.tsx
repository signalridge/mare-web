import { afterEach, describe, expect, test } from "bun:test";
import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { DIFF_PREVIEW_LINES } from "@mare-web/node-renderer";
import { ApprovalCard } from "../src/components/ApprovalCard";
import { Timeline } from "../src/components/Timeline";
import type { TimelineEntry } from "../src/state/timeline";

let cleanupFns: Array<() => void> = [];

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

const button = (root: HTMLElement, label: string) =>
  Array.from(root.querySelectorAll("button")).find((b) => b.textContent?.trim() === label) as
    | HTMLButtonElement
    | undefined;

function bigDiff(lines: number): string {
  return [
    "--- a/big.ts",
    "+++ b/big.ts",
    `@@ -0,0 +1,${lines} @@`,
    ...Array.from({ length: lines }, (_, i) => `+line ${i}`),
  ].join("\n");
}

describe("ApprovalCard diff review across identical diffs (#153 review)", () => {
  test("a second approval with the same diff resets its review state and can be approved", async () => {
    const diff = bigDiff(DIFF_PREVIEW_LINES + 100);
    const answers: Array<{ rpcId: number; decision: string }> = [];
    const approval = (rpcId: number) => ({
      rpcId,
      params: { session_id: "s1", kind: "tool", tool: "edit", diff, cwd: "/repo" },
      resolve: () => {},
    });
    const [current, setCurrent] = createSignal(approval(11));
    const root = mount(() => (
      <ApprovalCard
        approval={current() as any}
        onAnswer={(decision) => answers.push({ rpcId: current().rpcId, decision })}
      />
    ));
    await Bun.sleep(10);

    expect(button(root, "Allow once")!.disabled).toBe(true);
    button(root, "Mark reviewed")!.click();
    await Bun.sleep(10);
    button(root, "Allow once")!.click();
    expect(answers).toEqual([{ rpcId: 11, decision: "allow" }]);

    setCurrent(approval(12));
    await Bun.sleep(10);
    expect(button(root, "Allow once")!.disabled).toBe(true);
    const mark = button(root, "Mark reviewed");
    expect(mark).toBeDefined();
    mark!.click();
    await Bun.sleep(10);
    expect(button(root, "Allow once")!.disabled).toBe(false);
    button(root, "Allow once")!.click();
    expect(answers).toEqual([
      { rpcId: 11, decision: "allow" },
      { rpcId: 12, decision: "allow" },
    ]);
  });
});

describe("transcript search inside truncated diffs (#153 review)", () => {
  test("a match past the preview rows auto-expands the diff and receives the current highlight", async () => {
    const observers: Array<{ cb: ResizeObserverCallback; targets: Set<Element> }> = [];
    const OrigRO = globalThis.ResizeObserver;
    (globalThis as any).ResizeObserver = class {
      private rec: { cb: ResizeObserverCallback; targets: Set<Element> };
      constructor(cb: ResizeObserverCallback) {
        this.rec = { cb, targets: new Set() };
        observers.push(this.rec);
      }
      observe(el: Element) {
        this.rec.targets.add(el);
      }
      unobserve(el: Element) {
        this.rec.targets.delete(el);
      }
      disconnect() {}
    };
    try {
      const total = DIFF_PREVIEW_LINES + 100;
      const content = Array.from({ length: total }, (_, i) =>
        i === DIFF_PREVIEW_LINES + 50 ? "const needlezq = 1;" : `const v${i} = ${i};`,
      ).join("\n");
      const entries: TimelineEntry[] = [
        {
          kind: "assistant",
          id: "a1",
          streaming: false,
          blocks: [
            {
              type: "tool_call",
              toolCallId: "tc-edit",
              name: "edit",
              status: "completed",
              argumentsText: "",
              arguments: { path: "/repo/big.ts", old_string: "", new_string: content },
              output: "",
              outputByteOffset: 0,
              resultText: "Edited big.ts",
            },
          ],
        },
      ];
      const root = mount(() => <Timeline searchOpen={true} workspaceCwd="/repo" entries={entries} />);
      const scrollEl = root.querySelector(".timeline-scroll") as HTMLElement;
      Object.defineProperty(scrollEl, "clientWidth", { value: 900, configurable: true });
      Object.defineProperty(scrollEl, "clientHeight", { value: 700, configurable: true });
      for (const obs of observers) {
        if (obs.targets.has(scrollEl)) {
          obs.cb([{ target: scrollEl } as unknown as ResizeObserverEntry], {} as ResizeObserver);
        }
      }
      await Bun.sleep(20);

      const diffRows = () => root.querySelectorAll(".diff-line").length;
      // The tool card starts collapsed; at most the preview would ever render without a match.
      expect(diffRows()).toBeLessThanOrEqual(DIFF_PREVIEW_LINES);

      const input = root.querySelector('input[aria-label="Search transcript"]') as HTMLInputElement;
      input.value = "needlezq";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      await Bun.sleep(40);

      expect(root.querySelector('[data-component="search-match-count"]')?.textContent?.trim()).toBe("1 of 1");
      expect(diffRows()).toBeGreaterThan(DIFF_PREVIEW_LINES);
      const marks = Array.from(root.querySelectorAll(".diff-line mark.search-highlight"));
      expect(marks.map((m) => m.textContent)).toEqual(["needlezq"]);
      expect(marks[0]!.classList.contains("search-highlight-current")).toBe(true);

      // Clearing the search returns to the bounded preview.
      input.value = "";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      await Bun.sleep(40);
      expect(diffRows()).toBeLessThanOrEqual(DIFF_PREVIEW_LINES);
    } finally {
      (globalThis as any).ResizeObserver = OrigRO;
    }
  });
});
