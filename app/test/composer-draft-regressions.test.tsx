import { afterEach, describe, expect, test } from "bun:test";
import { render } from "solid-js/web";
import { Composer } from "../src/components/Composer";
import { loadPersistedComposerDraft, savePersistedComposerDraft } from "../src/state/composerDrafts";
import { createMareStore, type ComposerAttachment } from "../src/state/store";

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

const DRAFTS_KEY = "mare:web:composer-drafts:v1";

/** Back localStorage with a store that throws QuotaExceededError past `quotaChars`. */
function withQuotaStorage(quotaChars: number, body: () => void) {
  const data = new Map<string, string>();
  const storage = {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => {
      let used = 0;
      for (const [key, val] of data) if (key !== k) used += key.length + val.length;
      if (used + k.length + v.length > quotaChars) throw new DOMException("quota", "QuotaExceededError");
      data.set(k, v);
    },
    removeItem: (k: string) => void data.delete(k),
    clear: () => data.clear(),
    key: (i: number) => [...data.keys()][i] ?? null,
    get length() {
      return data.size;
    },
  };
  const desc = Object.getOwnPropertyDescriptor(window, "localStorage");
  Object.defineProperty(window, "localStorage", { value: storage, configurable: true });
  try {
    body();
  } finally {
    if (desc) Object.defineProperty(window, "localStorage", desc);
  }
}

/** Ensure the next save gets a strictly newer `updatedAt` than the previous one. */
function nextMillisecond() {
  const start = Date.now();
  while (Date.now() === start) {
    // spin
  }
}

const imageAtt = (name: string, chars: number): ComposerAttachment => ({
  id: name,
  kind: "image",
  name,
  mime: "image/png",
  size: chars,
  data: "A".repeat(chars),
});

describe("persisted composer drafts under quota (#154)", () => {
  test("an oversized draft keeps other sessions' drafts and drops only its own attachment payloads", () => {
    withQuotaStorage(200_000, () => {
      savePersistedComposerDraft("A", { text: "draft A", attachments: [], history: [] });
      nextMillisecond();
      // Each screenshot is under the 512 KiB per-attachment cap, together they exceed quota.
      const shots = Array.from({ length: 4 }, (_, i) => imageAtt(`shot-${i}.png`, 100_000));
      savePersistedComposerDraft("B", { text: "draft B", attachments: shots, history: [] });

      expect(loadPersistedComposerDraft("A")?.text).toBe("draft A");
      const b = loadPersistedComposerDraft("B");
      expect(b?.text).toBe("draft B");
      expect(b?.attachments).toEqual([]);
      const raw = JSON.parse(window.localStorage.getItem(DRAFTS_KEY)!);
      expect(raw.B.droppedQuotaAttachments).toEqual(shots.map((s) => s.name));
      expect(raw.B.droppedLargeAttachments).toBeUndefined();
    });
  });

  test("a draft that cannot fit even without attachments leaves stored drafts untouched", () => {
    withQuotaStorage(50_000, () => {
      savePersistedComposerDraft("A", { text: "draft A", attachments: [], history: [] });
      nextMillisecond();
      savePersistedComposerDraft("B", { text: "x".repeat(60_000), attachments: [], history: [] });
      expect(loadPersistedComposerDraft("A")?.text).toBe("draft A");
      expect(loadPersistedComposerDraft("B")).toBeNull();
    });
  });
});

describe("Composer failed send rollback (#154)", () => {
  test("restores the failed prompt and attachments even after the user started typing", async () => {
    let rejectSend!: (err: Error) => void;
    const sent: Array<{ text: string; attachments?: ComposerAttachment[] }> = [];
    const att: ComposerAttachment = {
      id: "f1",
      kind: "file",
      name: "notes.txt",
      mime: "text/plain",
      size: 5,
      textContent: "notes",
    };
    const root = mount(() => (
      <Composer
        sessionId="s1"
        disabled={false}
        canSubmit={true}
        busy={false}
        queue={[]}
        commands={[]}
        getSessionDraft={() => ({ text: "", attachments: [att], history: [] })}
        saveSessionDraft={() => {}}
        onSend={(text, _mode, attachments) => {
          sent.push({ text, attachments });
          return new Promise<void>((_, reject) => (rejectSend = reject));
        }}
        onCancel={() => {}}
        onDeleteQueued={() => {}}
      />
    ));
    await Bun.sleep(10);
    const ta = root.querySelector("textarea#composer-input") as HTMLTextAreaElement;
    ta.value = "first prompt";
    ta.dispatchEvent(new Event("input", { bubbles: true }));
    ta.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await Bun.sleep(10);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.attachments?.map((a) => a.name)).toEqual(["notes.txt"]);
    expect(ta.value).toBe("");
    expect(root.textContent).not.toContain("notes.txt");

    ta.value = "new words";
    ta.dispatchEvent(new Event("input", { bubbles: true }));
    rejectSend(new Error("send failed"));
    await Bun.sleep(10);

    expect(ta.value).toBe("first prompt\n\nnew words");
    expect(root.textContent).toContain("notes.txt");
  });
});

describe("draft restore toast after quota eviction (#154 review)", () => {
  test("quota-evicted attachments are not blamed on the 512 KB per-file limit", () => {
    withQuotaStorage(200_000, () => {
      const socketFactory = () => ({
        readyState: 0,
        send() {},
        close() {},
        addEventListener() {},
        removeEventListener() {},
      });
      const store = createMareStore({ url: "ws://localhost/rpc", socketFactory, persistTabSession: true });
      const shots = Array.from({ length: 3 }, (_, i) => imageAtt(`shot-${i}.png`, 75_000));
      store.saveComposerDraft("s-quota", { text: "keep me", attachments: shots, history: [] });

      // Fresh store sharing storage, as after a reload.
      const reloaded = createMareStore({ url: "ws://localhost/rpc", socketFactory, persistTabSession: true });
      expect(reloaded.getComposerDraft("s-quota")?.text).toBe("keep me");
      const warnings = reloaded.toasts().filter((t) => t.level === "warning").map((t) => t.text);
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain("shot-0.png");
      expect(warnings[0]).toContain("browser draft storage");
      expect(warnings[0]).not.toContain("512 KB");
      // consumed once
      expect(reloaded.getComposerDraft("s-quota")?.text).toBe("keep me");
      store.stop();
      reloaded.stop();
    });
  });
});
