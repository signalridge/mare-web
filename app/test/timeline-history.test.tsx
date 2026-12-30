import { afterEach, beforeEach, expect, test } from "bun:test";
import { batch, createSignal } from "solid-js";
import { render } from "solid-js/web";
import { Timeline } from "../src/components/Timeline";
import type { HistoryWindow } from "../src/state/historyWindow";
import type { TimelineEntry } from "../src/state/timeline";

const ROW_HEIGHT = 140;
const VIEWPORT_HEIGHT = 600;
const originalHeights = (["clientHeight", "offsetHeight"] as const).map(
  (name) => [name, Object.getOwnPropertyDescriptor(HTMLElement.prototype, name)] as const,
);
let dispose: (() => void) | undefined;

beforeEach(() => {
  for (const [name] of originalHeights) {
    Object.defineProperty(HTMLElement.prototype, name, {
      configurable: true,
      get(this: HTMLElement) {
        return this.classList.contains("timeline-scroll") ? VIEWPORT_HEIGHT : ROW_HEIGHT;
      },
    });
  }
});

afterEach(() => {
  dispose?.();
  dispose = undefined;
  for (const [name, descriptor] of originalHeights) {
    if (descriptor) Object.defineProperty(HTMLElement.prototype, name, descriptor);
    else Reflect.deleteProperty(HTMLElement.prototype, name);
  }
  document.body.innerHTML = "";
});

const messages = (from: number, to: number): TimelineEntry[] =>
  Array.from({ length: to - from }, (_, i) => ({ kind: "user", id: `u${from + i}`, text: `message #${from + i}#`, images: [] }));

const windowAt = (olderCursor: string): HistoryWindow => ({
  sessionId: "s1",
  epoch: "ep1",
  olderCursor,
  loading: false,
  error: false,
  lateResults: [],
});

/** A search whose match, message 230, is below the drawn rows of a window that holds 200 to 249. */
async function searchFor230() {
  const [entries, setEntries] = createSignal(messages(200, 250));
  const [history, setHistory] = createSignal(windowAt("c1"));
  const root = document.createElement("div");
  document.body.appendChild(root);
  dispose = render(() => <Timeline searchOpen={true} entries={entries()} history={history()} />, root);
  const scroller = root.querySelector(".timeline-scroll") as HTMLElement;
  Object.defineProperty(scroller, "scrollHeight", { get: () => entries().length * ROW_HEIGHT });
  const scrollTo = (top: number) => {
    scroller.scrollTop = top;
    // As in a browser, the scroll event follows in a later frame.
    setTimeout(() => scroller.dispatchEvent(new Event("scroll")), 10);
  };
  scroller.scrollTo = ((options: ScrollToOptions) => scrollTo(options.top ?? 0)) as typeof scroller.scrollTo;
  await Bun.sleep(50);

  const input = root.querySelector<HTMLInputElement>("input")!;
  input.value = "#230#";
  input.dispatchEvent(new Event("input", { bubbles: true }));
  return {
    scroller,
    scrollTo,
    currentMatch: () => root.querySelector("mark.search-highlight-current")?.textContent,
    drawn: (n: number) => scroller.textContent!.includes(`message #${n}#`),
    prependOlderPage: () =>
      batch(() => {
        setHistory(windowAt("c2"));
        setEntries([...messages(0, 200), ...entries()]);
      }),
  };
}

test("a search jump that has not landed yet follows its row when an older page is put before it", async () => {
  const t = await searchFor230();
  expect(t.drawn(230)).toBe(false);
  t.prependOlderPage();
  await Bun.sleep(300);
  expect(t.currentMatch()).toBe("#230#");
});

test("an older page does not take a reader who left the match back to it", async () => {
  const t = await searchFor230();
  await Bun.sleep(300);
  expect(t.currentMatch()).toBe("#230#");

  t.scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -9000 }));
  t.scrollTo(0);
  await Bun.sleep(50);
  expect(t.drawn(200)).toBe(true);
  t.prependOlderPage();
  await Bun.sleep(300);
  expect(t.drawn(200)).toBe(true);
  expect(t.drawn(230)).toBe(false);
});
