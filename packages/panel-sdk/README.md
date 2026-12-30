# `@mare-web/panel-sdk`

Sandboxed iframe host/client SDK for the `mare.panel/1` plugin panel protocol.

## Locale API

Plugin panels receive only the host app's active resolved UI locale (for example `"en"`, `"zh-CN"`, or `"ja"`). No new permission is required, and no raw host preference, `navigator.languages`, or other user metadata is forwarded to the iframe.

- `ctx.locale: string` — the current active UI locale. Always reflects the latest valid value sent in `INIT.locale` or a subsequent `LOCALE` message. When connected to an older app that omits `INIT.locale` (or sends a malformed tag), `ctx.locale` defaults to `"en"`.
- `ctx.onLocaleChange(cb: (locale: string) => void): () => void` — subscribes to future locale changes and returns an unsubscribe function. A subscriber registered after a `LOCALE` update reads the current value from `ctx.locale` and receives subsequent changes only. Duplicate or malformed `LOCALE` messages are ignored, and listener errors are isolated so other subscribers keep running. After panel disposal, listeners are cleared and `onLocaleChange` returns a no-op unsubscribe function.
- `setupPanelLifecycle(ctx, refreshFn, pollIntervalMs?)` — automatically mirrors `ctx.locale` onto `document.documentElement.lang` via `applyPanelLocaleToDocument` and unsubscribes on cleanup.
- **Backward compatibility:** older panel bundles that do not handle `type: "LOCALE"` safely ignore unrecognized protocol messages.

### Host bridge

- `createPanelHostBridge({ ..., locale })` — passes the active resolved locale in `INIT.locale` (defaults to `"en"` when omitted or malformed).
- `bridge.updateLocale(locale): boolean` — pushes a `LOCALE` message when the tag is valid and differs from the last sent value; returns `false` for malformed, duplicate, or post-dispose updates.

### Example

```ts
import { mountMarePanel } from "@mare-web/panel-sdk";

mountMarePanel((ctx) => {
  const renderCopy = (loc: string) => {
    root.textContent = loc === "ja" ? "パネル" : loc === "zh-CN" ? "面板" : "Panel";
  };

  renderCopy(ctx.locale);
  const stopLocale = ctx.onLocaleChange(renderCopy);

  return () => {
    stopLocale();
  };
});
```
