import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import {
  LOCALE_STORAGE_KEY,
  loadLocaleCatalog,
  resetI18nState,
  setLocaleOverride,
  t,
} from "../src/i18n";
import { createStableAnnouncement } from "../src/i18n/format";
import { CommandPalette, type PaletteItem } from "../src/surfaces/CommandPalette";
import { InteractionDialog } from "../src/components/InteractionDialog";
import { Sidebar } from "../src/components/Sidebar";
import type { PendingDialog } from "../src/state/store";

let dispose: (() => void) | undefined;

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem(LOCALE_STORAGE_KEY, "en");
  resetI18nState();
});

afterEach(() => {
  dispose?.();
  dispose = undefined;
  document.body.innerHTML = "";
  localStorage.clear();
  localStorage.setItem(LOCALE_STORAGE_KEY, "en");
  resetI18nState();
});

async function flushMicrotasks(ticks = 4): Promise<void> {
  for (let i = 0; i < ticks; i += 1) {
    await Promise.resolve();
  }
}

describe("i18n W2 contracts", () => {
  test("CommandPalette matches both visible localized title and English searchText, keeping query and focus on locale switch", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    await loadLocaleCatalog("zh-CN");

    const items = (): PaletteItem[] => [
      {
        id: "action:open-settings",
        category: "Action",
        title: t("palette.openSettings"),
        searchText: "Open Settings & runtime options",
        run: () => {},
      },
      {
        id: "action:new-session",
        category: "Action",
        title: t("palette.newSession"),
        searchText: "New session",
        run: () => {},
      },
    ];

    dispose = render(
      () => <CommandPalette open={true} onClose={() => {}} items={items()} />,
      container,
    );
    await flushMicrotasks();

    const input = document.querySelector<HTMLInputElement>(
      '[data-component="command-palette"] input[role="combobox"]',
    )!;
    expect(input).toBeTruthy();

    // Switch to zh-CN while palette is open; type English alias
    setLocaleOverride("zh-CN");
    await flushMicrotasks();
    input.focus();
    input.value = "Settings";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await flushMicrotasks();

    expect(document.activeElement).toBe(input);
    expect(input.value).toBe("Settings");
    const englishMatched = document.querySelectorAll(
      '#cmd-palette-listbox [role="option"]',
    );
    expect(englishMatched.length).toBe(1);
    expect(englishMatched[0]!.textContent).toContain(t("palette.openSettings"));

    // Visible localized title also matches when searching in zh-CN
    const localizedTitle = t("palette.newSession");
    input.value = localizedTitle;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await flushMicrotasks();
    const localizedMatched = document.querySelectorAll(
      '#cmd-palette-listbox [role="option"]',
    );
    expect(localizedMatched.length).toBe(1);
    expect(localizedMatched[0]!.textContent).toContain(localizedTitle);

    // Switching back to English while open keeps query, focus, and still matches via English title
    setLocaleOverride("en");
    await flushMicrotasks();
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe(localizedTitle);
  });

  test("InteractionDialog keeps host option values verbatim under zh-CN and preserves focus, filter, and scroll on locale switch", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    await loadLocaleCatalog("zh-CN");
    setLocaleOverride("zh-CN");
    await flushMicrotasks();

    let resolved: unknown;
    const dialog: PendingDialog = {
      kind: "select",
      rpcId: 42,
      params: {
        title: "Host Title",
        allow_search: true,
        items: [
          { item_id: "host-a", label: "Host Option Alpha", detail: "host detail 1" },
          { item_id: "host-b", label: "Host Option Beta", detail: "host detail 2" },
        ],
      },
      resolve: (val) => {
        resolved = val;
      },
    };

    dispose = render(() => <InteractionDialog dialog={dialog} />, container);
    await new Promise((r) => setTimeout(r, 30));
    await flushMicrotasks();

    const filterInput = document.querySelector<HTMLInputElement>(
      '.dialog-content input[role="combobox"]',
    )!;
    const bodyEl = document.querySelector<HTMLDivElement>(".dialog-body")!;
    expect(filterInput).toBeTruthy();

    filterInput.focus();
    filterInput.value = "Beta";
    filterInput.dispatchEvent(new Event("input", { bubbles: true }));
    bodyEl.scrollTop = 24;
    await flushMicrotasks();

    // Switch locale while dialog is open
    setLocaleOverride("ja");
    await loadLocaleCatalog("ja");
    await new Promise((r) => setTimeout(r, 30));
    await flushMicrotasks();

    expect(document.activeElement).toBe(filterInput);
    expect(filterInput.value).toBe("Beta");
    expect(bodyEl.scrollTop).toBe(24);
    expect(document.querySelector(".dialog-title")?.textContent).toBe("Host Title");
    const opt = document.querySelector<HTMLButtonElement>('[role="option"]')!;
    expect(opt.textContent).toContain("Host Option Beta");

    // Selecting returns exact host-offered item_id and index
    opt.click();
    await flushMicrotasks();
    expect(resolved).toMatchObject({
      index: 1,
      item_id: "host-b",
      filter: "Beta",
    });
  });

  test("Sidebar keeps search text and focus when switching locale live", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    await loadLocaleCatalog("zh-CN");

    dispose = render(
      () => (
        <Sidebar
          open={true}
          sessions={[
            {
              session_id: "s1",
              name: "Alpha thread",
              cwd: "/repo",
              status: "idle",
              loaded: true,
              created_at_ms: Date.now(),
              updated_at_ms: Date.now(),
            },
          ]}
          activeSessionId="s1"
          onSelect={() => {}}
          onCreate={() => {}}
          onFork={() => {}}
          onDelete={() => {}}
        />
      ),
      container,
    );
    await flushMicrotasks();

    const search = container.querySelector<HTMLInputElement>("input.sidebar-search")!;
    search.focus();
    search.value = "Alpha";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    await flushMicrotasks();

    const enPlaceholder = search.placeholder;
    setLocaleOverride("zh-CN");
    await flushMicrotasks();

    expect(document.activeElement).toBe(search);
    expect(search.value).toBe("Alpha");
    expect(search.placeholder).not.toBe(enPlaceholder);
  });

  test("createStableAnnouncement ignores locale changes until semantic state changes", async () => {
    await loadLocaleCatalog("zh-CN");
    const [state, setState] = createSignal("connected");
    const container = document.createElement("div");
    document.body.appendChild(container);

    let liveText!: () => string;
    dispose = render(() => {
      liveText = createStableAnnouncement(state, () =>
        state() === "working" ? t("connection.assistantWorking") : t("connection.connected"),
      );
      return <div role="status">{liveText()}</div>;
    }, container);

    const initialEn = liveText();
    expect(initialEn).toBe(t("connection.connected"));

    // Switching language while semantic state stays the same must NOT mutate live text
    setLocaleOverride("zh-CN");
    await flushMicrotasks();
    expect(liveText()).toBe(initialEn);

    // Changing semantic state updates announcement in the new active language
    setState("working");
    await flushMicrotasks();
    expect(liveText()).toBe(t("connection.assistantWorking"));
    expect(liveText()).not.toBe("Assistant is working");
  });
});
