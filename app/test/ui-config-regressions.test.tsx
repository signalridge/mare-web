import { afterEach, describe, expect, test } from "bun:test";
import { render } from "solid-js/web";
import { TimelineEntryView } from "../src/components/Timeline";
import { APPEARANCE_STORAGE_KEY, resolvePersistedAppearanceOverride } from "../src/state/storeHelpers";
import { buildTimelineFromBaseline, type TimelineEntry } from "../src/state/timeline";

let cleanupFns: Array<() => void> = [];

afterEach(() => {
  for (const fn of cleanupFns.splice(0)) fn();
  document.body.innerHTML = "";
  localStorage.clear();
});

function mount(ui: () => any): HTMLDivElement {
  const root = document.createElement("div");
  document.body.appendChild(root);
  cleanupFns.push(render(ui, root));
  return root;
}

describe("UI/config fixes (#156)", () => {
  test("resolvePersistedAppearanceOverride reads mare:appearance-override, not the shell theme key", () => {
    expect(APPEARANCE_STORAGE_KEY).toBe("mare:appearance-override");
    localStorage.setItem("mare:shell-theme", "tui");
    localStorage.setItem("mare:appearance-override", "light");
    const snap = { appearance: "dark", revision: 1, styles: {} } as any;
    expect(resolvePersistedAppearanceOverride(snap)).toBe("light");
    // matching the server appearance is not an override
    expect(resolvePersistedAppearanceOverride({ ...snap, appearance: "light" })).toBeUndefined();
  });

  test("persisted ui/card records (kind, no custom_type) hydrate from baseline entries", () => {
    // Shape written by mare session/recorder.lua for ui.card(..., { persist = true }).
    const entries = buildTimelineFromBaseline(
      [
        {
          type: "custom",
          kind: "ui/card",
          data: {
            card_id: "card-1",
            title: "Deploy finished",
            markdown: "All **3** services healthy.",
            kind: "info",
            after_entry_id: "e-0",
          },
          entry_id: "e-card",
          at_entry_id: "e-0",
          created_at_ms: 1,
        },
        // internal journal records without visible copy stay hidden
        { type: "custom", kind: "agent/request", data: { attempt: 0 }, entry_id: "e-internal" },
      ],
      [],
    );
    expect(entries).toEqual([
      { kind: "notice", id: "e-card", level: "info", title: "Deploy finished", text: "All **3** services healthy." },
    ]);
  });

  test("Mermaid fences still render as diagrams once a markdown presenter result replaces the text", () => {
    const text = "Intro\n\n```mermaid\ngraph LR\nA-->B\n```\n\n```png\nother\n```";
    const entry: TimelineEntry = {
      kind: "assistant",
      id: "a1",
      streaming: false,
      blocks: [{ type: "text", text, byteOffset: text.length }],
    };
    const root = mount(() => (
      <TimelineEntryView
        entry={entry}
        presentations={{
          "a1:text:0": {
            document_id: "a1:text:0",
            source: text,
            revision: 1,
            render_seq: 1,
            pending: 0,
            enhanced: true,
            // The presenter only replaced the png fence; the mermaid fence is left to the client.
            node: { type: "presented_markdown", text, blocks: [{ start: text.indexOf("```png"), node: "presented png" }] },
          } as any,
        }}
      />
    ));
    expect(root.querySelector('[data-node-type="presented_markdown"]')).not.toBeNull();
    expect(root.querySelector('[data-component="mermaid-diagram"]')).not.toBeNull();
  });
});
