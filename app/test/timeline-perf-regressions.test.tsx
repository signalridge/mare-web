import { afterEach, describe, expect, test } from "bun:test";
import { render } from "solid-js/web";
import { Timeline } from "../src/components/Timeline";
import {
  aggregateFileChangesFromTools,
  aggregateTimelineFileChanges,
  collectTimelineToolCalls,
  sameToolCallList,
} from "../src/components/tool-registry";
import {
  applyTimelineEventImmutable,
  type TimelineEntry,
} from "../src/state/timeline";

let cleanupFns: Array<() => void> = [];

afterEach(() => {
  for (const fn of cleanupFns.splice(0)) fn();
  document.body.innerHTML = "";
});

function baseTimeline(): TimelineEntry[] {
  return [
    { kind: "user", id: "u1", text: "edit things" } as TimelineEntry,
    {
      kind: "assistant",
      id: "a1",
      streaming: true,
      blocks: [
        { type: "text", text: "Working", byteOffset: 7 },
        {
          type: "tool_call",
          toolCallId: "c1",
          name: "write",
          argumentsText: "",
          arguments: { path: "/repo/a.ts", content: "one\n" },
          status: "completed",
          output: "",
          outputByteOffset: 0,
        },
      ],
    },
    { kind: "compaction", id: "cmp-1", summary: "Compacting conversation..." },
  ];
}

describe("timeline reference stability (#152)", () => {
  test("no-op events keep the timeline reference; mutating events still publish", () => {
    const entries = baseTimeline();
    for (const type of [
      "status/changed",
      "usage/changed",
      "queue/changed",
      "turn/started",
    ]) {
      const res = applyTimelineEventImmutable(entries, {
        type,
        seq: 1,
        data: { state: "busy" },
      });
      expect(res.next).toBe(entries);
    }

    // compact/completed replaces an entry in place (array-level change) and must publish
    const compacted = applyTimelineEventImmutable(entries, {
      type: "compact/completed",
      seq: 2,
      data: { compact_id: "cmp-1", status: "completed", summary: "Summary" },
    });
    expect(compacted.next).not.toBe(entries);
    expect(
      compacted.next[2]?.kind === "compaction" && compacted.next[2].summary,
    ).toBe("Summary");
    expect(entries[2]?.kind === "compaction" && entries[2].summary).toBe(
      "Compacting conversation...",
    );

    // failed compaction removes the entry
    const removed = applyTimelineEventImmutable(entries, {
      type: "compact/completed",
      seq: 3,
      data: { compact_id: "cmp-1", status: "failed" },
    });
    expect(removed.next).toHaveLength(2);

    // push-only events and deltas publish too
    const printed = applyTimelineEventImmutable(entries, {
      type: "ui/print",
      seq: 4,
      data: { text: "hi" },
    });
    expect(printed.next).not.toBe(entries);
    expect(printed.next).toHaveLength(4);
    const delta = applyTimelineEventImmutable(entries, {
      type: "item/delta",
      seq: 5,
      data: { item_id: "a1", kind: "text", delta: "!", offset: 7 },
    });
    expect(delta.next).not.toBe(entries);
    expect(delta.next[1]).not.toBe(entries[1]);
    // a duplicate ui/print id is a no-op
    expect(
      applyTimelineEventImmutable(printed.next, {
        type: "ui/print",
        seq: 4,
        data: { text: "hi" },
      }).next,
    ).toBe(printed.next);
  });

  test("text deltas keep the derived tool-call list identity-stable", () => {
    const entries = baseTimeline();
    const before = collectTimelineToolCalls(entries);
    const { next } = applyTimelineEventImmutable(entries, {
      type: "item/delta",
      seq: 1,
      data: { item_id: "a1", kind: "text", delta: " more", offset: 7 },
    });
    expect(sameToolCallList(before, collectTimelineToolCalls(next))).toBe(true);

    const { next: withArgs } = applyTimelineEventImmutable(next, {
      type: "item/delta",
      seq: 2,
      data: {
        item_id: "a1",
        kind: "tool_arguments",
        tool_call_id: "c2",
        name: "edit",
        delta: "{",
        offset: 0,
      },
    });
    expect(sameToolCallList(before, collectTimelineToolCalls(withArgs))).toBe(
      false,
    );
  });

  test("aggregateFileChangesFromTools matches aggregateTimelineFileChanges", () => {
    const entries = baseTimeline();
    expect(
      aggregateFileChangesFromTools(collectTimelineToolCalls(entries), "/repo"),
    ).toEqual(aggregateTimelineFileChanges(entries, "/repo"));
  });

  test("streamed tool_arguments only JSON.parse once the object can be complete", () => {
    let entries: TimelineEntry[] = [
      { kind: "assistant", id: "a1", streaming: true, blocks: [] },
    ];
    const chunks = ['{"path":', ' "/repo/a.ts", "content": "x', "yz", '"}  \n'];
    const origParse = JSON.parse;
    let parses = 0;
    JSON.parse = ((text: string, reviver?: any) => {
      parses += 1;
      return origParse(text, reviver);
    }) as typeof JSON.parse;
    let offset = 0;
    try {
      for (const delta of chunks) {
        entries = applyTimelineEventImmutable(entries, {
          type: "item/delta",
          seq: offset,
          data: {
            item_id: "a1",
            kind: "tool_arguments",
            tool_call_id: "c1",
            name: "write",
            delta,
            offset,
          },
        }).next;
        offset += delta.length;
      }
    } finally {
      JSON.parse = origParse;
    }
    expect(parses).toBe(1);
    const tool =
      entries[0]?.kind === "assistant" ? entries[0].blocks[0] : undefined;
    expect(tool?.type === "tool_call" && tool.arguments).toEqual({
      path: "/repo/a.ts",
      content: "xyz",
    });
  });
});

describe("Timeline row measurement (#152)", () => {
  test("rows rely on the virtualizer's shared ResizeObserver instead of one observer per row", async () => {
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
      const root = document.createElement("div");
      document.body.appendChild(root);
      const entries: TimelineEntry[] = Array.from({ length: 4 }, (_, i) => ({
        kind: "print",
        id: `p${i}`,
        text: `line ${i}`,
      })) as TimelineEntry[];
      cleanupFns.push(render(() => <Timeline entries={entries} />, root));
      const scrollEl = root.querySelector(".timeline-scroll") as HTMLElement;
      Object.defineProperty(scrollEl, "clientWidth", {
        value: 800,
        configurable: true,
      });
      Object.defineProperty(scrollEl, "clientHeight", {
        value: 600,
        configurable: true,
      });
      for (const obs of observers) {
        if (obs.targets.has(scrollEl)) {
          obs.cb([{ target: scrollEl } as unknown as ResizeObserverEntry], {} as ResizeObserver);
        }
      }
      await Bun.sleep(20);

      const rows = Array.from(root.querySelectorAll(".entry-row"));
      expect(rows.length).toBeGreaterThan(1);
      const rowObservers = observers.filter((o) =>
        rows.some((r) => o.targets.has(r)),
      );
      expect(rowObservers).toHaveLength(1);
      expect(rows.every((r) => rowObservers[0]!.targets.has(r))).toBe(true);
    } finally {
      (globalThis as any).ResizeObserver = OrigRO;
    }
  });
});
