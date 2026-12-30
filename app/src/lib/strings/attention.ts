/** User-visible strings of the attention signals (tab title and browser notifications), kept together for translation. */
export const attentionStrings = {
  /** Shown when the status is blocked but carries no message. */
  waitingForInput: "waiting for input",
  /** Title prefix after a turn finished. */
  done: "done",
  /** Suffix of every tab title. */
  appName: "mare",
  /** Settings section heading for browser-local preferences. */
  thisBrowserHeading: "This browser",
  /** Toggle label for opt-in browser notifications. */
  notifyToggleLabel: "Notify me when mare needs me",
  /** Short description under the browser notifications toggle. */
  notifyToggleDescription:
    "Show a browser notification when a hidden or unfocused tab is waiting for input or finishes a turn.",
  /** Toggle button text when browser notifications are enabled. */
  notifyOn: "On",
  /** Toggle button text when browser notifications are disabled. */
  notifyOff: "Off",
  /** Shown when the page is not in a secure context (plain HTTP). */
  notifyInsecureContext: "Browser notifications require HTTPS or localhost.",
  /** Shown when the browser has no Notification API. */
  notifyUnsupported: "Browser notifications are unavailable in this browser.",
  /** Shown when notification permission was denied or dismissed. */
  notifyPermissionDenied:
    "Notifications are blocked. Allow them in your browser settings, then try again.",
} as const;
