import type { UiViewport } from "../rpc/types";

const DEFAULT_COLS = 80;
const DEFAULT_ROWS = 24;

/**
 * Measure container pixel dimensions into monospace column/row counts
 * (`design doc A.5`: width = px / 1ch, height = px / line-height).
 */
export function measureViewport(el?: HTMLElement | null): UiViewport {
  if (!el || typeof window === "undefined") {
    return {
      width: DEFAULT_COLS,
      height: DEFAULT_ROWS,
      supports_images: true,
      supports_artifact_images: false,
    };
  }

  let chPx = 7.6;
  let linePx = 18.5;

  try {
    const cs = window.getComputedStyle(el);
    const fontSize = Number.parseFloat(cs.fontSize || "12.5") || 12.5;
    linePx = Number.parseFloat(cs.lineHeight || "") || fontSize * 1.45;
    // Measure an inline `0` probe if layout is available.
    const probe = document.createElement("span");
    probe.textContent = "0000000000";
    probe.style.position = "absolute";
    probe.style.visibility = "hidden";
    probe.style.whiteSpace = "pre";
    probe.style.fontFamily =
      'var(--font-mono, "JetBrains Mono", "Fira Code", ui-monospace, monospace)';
    probe.style.fontSize = "12.5px";
    el.appendChild(probe);
    const rect = probe.getBoundingClientRect();
    el.removeChild(probe);
    if (rect.width > 0) chPx = rect.width / 10;
  } catch {
    // HappyDOM / headless fallback
  }

  const pxW = el.clientWidth || window.innerWidth || 0;
  const pxH = el.clientHeight || window.innerHeight || 0;

  const width =
    pxW > 0 ? Math.max(20, Math.min(10000, Math.floor(pxW / chPx))) : DEFAULT_COLS;
  const height =
    pxH > 0 ? Math.max(10, Math.min(10000, Math.floor(pxH / linePx))) : DEFAULT_ROWS;

  return {
    width,
    height,
    supports_images: true,
    supports_artifact_images: false,
  };
}
