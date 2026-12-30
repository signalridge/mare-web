import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register();

// Pin English for existing unit tests regardless of the host runner's navigator locale.
if (typeof navigator !== "undefined") {
  Object.defineProperty(navigator, "language", { value: "en-US", configurable: true });
  Object.defineProperty(navigator, "languages", { value: ["en-US", "en"], configurable: true });
}
if (typeof document !== "undefined" && document.documentElement) {
  document.documentElement.lang = "en";
}
