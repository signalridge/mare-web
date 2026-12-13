import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";
import { stripBidiControls } from "@mare-web/node-renderer";
import type { CommandInfo } from "../rpc/types";
export {
  applyUnifiedPatch,
  countDiffLines,
  getDiffLineTexts,
  reverseUnifiedPatch,
} from "@mare-web/node-renderer";

/** Merge conditional Tailwind class names following the shadcn/solid convention. */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}

/** Returns true when motion should be reduced by OS setting or mare's `reduce_motion` option. */
export function prefersReducedMotion(): boolean {
  if (typeof document !== "undefined" && document.documentElement.dataset.reduceMotion === "true") {
    return true;
  }
  if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  }
  return false;
}

/** Run a DOM state transition inside `document.startViewTransition` when permitted. */
export function runViewTransition(update: () => void): void {
  if (
    typeof document !== "undefined" &&
    typeof document.startViewTransition === "function" &&
    !prefersReducedMotion()
  ) {
    document.startViewTransition(update);
    return;
  }
  update();
}

export function formatCompactNum(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

export function formatWindowDuration(minutes: number): string {
  if (!Number.isFinite(minutes) || minutes <= 0) return "";
  if (minutes >= 1440) return `${Math.round(minutes / 1440)}d`;
  if (minutes >= 60) return `${Math.round(minutes / 60)}h`;
  return `${Math.round(minutes)}m`;
}

export function formatWindowLabel(minutes: number): string {
  const short = formatWindowDuration(minutes);
  return short ? `${short} window` : "";
}

export function isApplePlatform(): boolean {
  if (typeof navigator === "undefined") return false;
  const plat =
    (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform ??
    navigator.platform ??
    "";
  return /mac|iphone|ipad|ipod/i.test(plat);
}

export function splitMultiFileDiff(
  unified: string,
  fallbackPath = "patch",
): Array<{ path: string; unified: string }> {
  const trimmed = unified.endsWith("\n") ? unified.slice(0, -1) : unified;
  if (!trimmed) return [];
  const lines = trimmed.split("\n");

  const hasApplyPatchHeaders = lines.some((l) => /^\*\*\* (Update|Add|Delete) File: /.test(l));
  if (hasApplyPatchHeaders) {
    const out: Array<{ path: string; unified: string }> = [];
    let currentPath: string | null = null;
    let bucket: string[] = [];
    const flush = () => {
      if (currentPath && bucket.length > 0) {
        out.push({ path: currentPath, unified: bucket.join("\n") });
      }
      bucket = [];
    };
    for (const line of lines) {
      if (line === "*** Begin Patch" || line === "*** End Patch") continue;
      const m = /^\*\*\* (?:Update|Add|Delete) File:\s*(.+)$/.exec(line);
      if (m) {
        flush();
        currentPath = m[1]!.trim();
        bucket.push(line);
      } else {
        const move = /^\*\*\* Move to:\s*(.+)$/.exec(line);
        if (move && currentPath) {
          currentPath = move[1]!.trim();
        }
        bucket.push(line);
      }
    }
    flush();
    if (out.length > 0) return out;
  }

  const hasGitHeaders = lines.some((l) => l.startsWith("diff --git "));
  if (hasGitHeaders) {
    const out: Array<{ path: string; unified: string }> = [];
    let currentPath = fallbackPath;
    let bucket: string[] = [];
    const flush = () => {
      if (bucket.length > 0) {
        out.push({ path: currentPath, unified: bucket.join("\n") });
      }
      bucket = [];
    };
    for (const line of lines) {
      if (line.startsWith("diff --git ")) {
        flush();
        const m = /^diff --git a\/(.+?) b\/(.+)$/.exec(line);
        currentPath = m?.[2] ?? fallbackPath;
      } else {
        if (line.startsWith("+++ b/")) currentPath = line.slice(6).trim();
        bucket.push(line);
      }
    }
    flush();
    if (out.length > 0) return out;
  }

  // Single unified diff possibly carrying +++ b/<path>
  let detectedPath = fallbackPath;
  for (const line of lines) {
    if (line.startsWith("+++ ") && line !== "+++ /dev/null") {
      detectedPath = line.slice(4).replace(/^b\//, "").trim() || fallbackPath;
      break;
    }
  }
  return [{ path: detectedPath, unified: trimmed }];
}

/** True during IME composition (`isComposing` or keyCode 229). */
export function isComposingKeyEvent(ev: KeyboardEvent): boolean {
  return ev.isComposing || ev.keyCode === 229;
}

/** Extract a concise human-readable error message from a string or structured RPC error object. */
export function formatErrorText(err: unknown): string | undefined {
  if (!err) return undefined;
  if (typeof err === "string") return err;
  if (typeof err === "object") {
    const rec = err as Record<string, unknown>;
    const msg = typeof rec.message === "string" ? rec.message.trim() : "";
    const code = typeof rec.code === "string" ? rec.code.trim() : "";
    if (msg && code) {
      return msg.toLowerCase() === code.toLowerCase() ? msg : `${code}: ${msg}`;
    }
    if (msg) return msg;
    if (code) return code;
    try {
      return JSON.stringify(rec);
    } catch {
      return undefined;
    }
  }
  return String(err);
}

/** Returns true when `el` is a connected, non-inert, enabled interactive HTMLElement (never `<body>`/`<html>`). */
export function isUsableFocusElement(el: unknown): el is HTMLElement {
  if (typeof HTMLElement === "undefined" || !(el instanceof HTMLElement)) return false;
  if (!el.isConnected) return false;
  if (typeof document !== "undefined" && (el === document.body || el === document.documentElement)) {
    return false;
  }
  if (el.hasAttribute("disabled")) return false;
  if (el.closest("[data-closed]") || el.closest("[inert]")) return false;
  return true;
}

/** Focus `el` if usable, returning whether focus actually landed on `el`. */
export function focusElementSafely(el: unknown, opts?: FocusOptions): boolean {
  if (!isUsableFocusElement(el)) return false;
  el.focus(opts);
  return typeof document === "undefined" ? true : document.activeElement === el;
}

/**
 * Strip `workspaceCwd` prefix from `rawPath` when `rawPath` lies inside `workspaceCwd`,
 * returning a clean workspace-relative path for compact UI display.
 */
export function formatWorkspaceRelativePath(rawPath: string, workspaceCwd?: string): string {
  const cleanPath = stripBidiControls(rawPath);
  if (!workspaceCwd) return cleanPath;
  const cleanCwd = stripBidiControls(workspaceCwd).replace(/[\\/]+$/, "");
  if (!cleanCwd) return cleanPath;
  if (cleanPath === cleanCwd) return ".";
  const normPath = cleanPath.replace(/\\/g, "/");
  const normCwd = cleanCwd.replace(/\\/g, "/");
  if (normPath === normCwd) return ".";
  if (normPath.startsWith(`${normCwd}/`)) {
    return cleanPath.slice(cleanCwd.length + 1) || ".";
  }
  return cleanPath;
}

/** Semantic major/minor comparison for RPC protocol versions (e.g. `"3.2"` >= `3.1`). */
export function isProtocolAtLeast(
  version: string | null | undefined,
  minMajor: number,
  minMinor: number,
): boolean {
  if (!version) return false;
  const m = /^(\d+)\.(\d+)/.exec(version.trim());
  if (!m) return false;
  const major = Number(m[1]);
  const minor = Number(m[2]);
  return major > minMajor || (major === minMajor && minor >= minMinor);
}

/** Return true when a host command is executable in the Web UI (excludes TUI-only & local-only commands). */
export function isWebAvailableCommand(
  cmd: Pick<CommandInfo, "local_only" | "availability">,
): boolean {
  if (cmd.local_only) return false;
  if (cmd.availability === "tui") return false;
  if (Array.isArray(cmd.availability) && cmd.availability.includes("tui")) return false;
  return true;
}
