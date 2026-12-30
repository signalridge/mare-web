import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import { applyPatch, createTwoFilesPatch, parsePatch, reversePatch } from "diff";
import { BidiText, SplitHighlightPath, useSearchHighlight } from "./BidiText";
import { stripBidiControls } from "./core/bidi";
import { formatNodeLabel, useNodeRendererLabels, type NodeRendererLabels } from "./labels";

/** Apply a unified diff patch to `text`, returning the patched string or `null` if it fails to apply. */
export function applyUnifiedPatch(text: string, unified: string): string | null {
  try {
    const res = applyPatch(text, unified);
    return typeof res === "string" ? res : null;
  } catch {
    return null;
  }
}

/** Invert and apply a unified diff patch to `newText` to recover the prior string, or `null` if it fails. */
export function reverseUnifiedPatch(newText: string, unified: string): string | null {
  if (!unified.trim()) return null;
  try {
    const parsed = parsePatch(unified);
    if (parsed.length === 0 || parsed.every((p) => p.hunks.length === 0)) {
      return null;
    }
    const reversed = reversePatch(parsed);
    const target = Array.isArray(reversed) ? reversed[0] : reversed;
    if (!target) return null;
    const res = applyPatch(newText, target);
    return typeof res === "string" ? res : null;
  } catch {
    return null;
  }
}

export interface DiffViewProps {
  unified?: string;
  oldText?: string;
  newText?: string;
  path?: string;
  hideHeader?: boolean;
  onFullDiffViewed?: () => void;
  /**
   * Identifies the review request. A new key resets the review state even when the diff text is
   * identical (cached diff lines keep the same reference, so `lines` alone would not change).
   */
  reviewKey?: string | number;
  labels?: Partial<NodeRendererLabels>;
}

interface DiffLine {
  kind: "add" | "del" | "ctx" | "hunk";
  gutter: string;
  text: string;
}

function parseUnifiedDiff(unified: string): DiffLine[] {
  const normalized = unified.endsWith("\n") ? unified.slice(0, -1) : unified;
  if (!normalized) return [];
  const lines = normalized.split("\n");
  const out: DiffLine[] = [];
  let seenHunk = false;
  for (const line of lines) {
    if (
      !seenHunk &&
      (line.startsWith("--- ") || line.startsWith("+++ ") || line.startsWith("Index:") || line.startsWith("==="))
    ) {
      continue;
    }
    if (line.startsWith("diff --git ")) {
      seenHunk = false;
    }
    if (line.startsWith("@@")) {
      seenHunk = true;
      const text = line.replace(/^@@\s*/, "").replace(/\s*@@$/, "");
      out.push({ kind: "hunk", gutter: "@@", text });
    } else if (line.startsWith("+")) {
      out.push({ kind: "add", gutter: "+", text: line.slice(1) });
    } else if (line.startsWith("-")) {
      out.push({ kind: "del", gutter: "-", text: line.slice(1) });
    } else if (line.startsWith("*** ")) {
      seenHunk = false;
      out.push({ kind: "hunk", gutter: "*", text: line.slice(4) });
    } else {
      out.push({ kind: "ctx", gutter: " ", text: line.startsWith(" ") ? line.slice(1) : line });
    }
  }
  return out;
}

/** `DiffView`, `countDiffLines` and `getDiffLineTexts` often parse the same diff back to back. */
const MAX_DIFF_LINES_CACHE = 32;
const diffLinesCache = new Map<string, readonly DiffLine[]>();
const EMPTY_DIFF_LINES: readonly DiffLine[] = [];

function computeDiffLines(diff: { unified?: string; oldText?: string; newText?: string; path?: string }): DiffLine[] {
  if (diff.unified) {
    return parseUnifiedDiff(diff.unified);
  }
  const patch = createTwoFilesPatch(diff.path ?? "file", diff.path ?? "file", diff.oldText ?? "", diff.newText ?? "");
  return parseUnifiedDiff(patch);
}

function extractDiffLines(diff: {
  unified?: string;
  oldText?: string;
  newText?: string;
  path?: string;
}): readonly DiffLine[] {
  if (!diff.unified && diff.oldText === undefined && diff.newText === undefined) {
    return EMPTY_DIFF_LINES;
  }
  const key = diff.unified
    ? `u\u0000${diff.unified}`
    : `t\u0000${diff.path ?? ""}\u0000${diff.oldText ?? ""}\u0000${diff.newText ?? ""}`;
  const cached = diffLinesCache.get(key);
  if (cached) {
    diffLinesCache.delete(key);
    diffLinesCache.set(key, cached);
    return cached;
  }
  const lines = computeDiffLines(diff);
  diffLinesCache.set(key, lines);
  if (diffLinesCache.size > MAX_DIFF_LINES_CACHE) {
    const oldest = diffLinesCache.keys().next().value;
    if (oldest !== undefined) diffLinesCache.delete(oldest);
  }
  return lines;
}

/** Large diffs render this many lines until "Show all" is pressed. */
export const DIFF_PREVIEW_LINES = 400;

/** Return the ordered line text strings rendered inside `<DiffView>` for search matching. */
export function getDiffLineTexts(diff: {
  unified?: string;
  oldText?: string;
  newText?: string;
  path?: string;
}): string[] {
  return extractDiffLines(diff).map((line) => line.text);
}

export function countDiffLines(diff: {
  unified?: string;
  oldText?: string;
  newText?: string;
  path?: string;
}): { adds: number; dels: number } {
  const parsed = extractDiffLines(diff);
  if (parsed.length === 0) return { adds: 0, dels: 0 };
  let adds = 0;
  let dels = 0;
  for (const line of parsed) {
    if (line.kind === "add") adds++;
    else if (line.kind === "del") dels++;
  }
  return { adds, dels };
}

export function DiffView(props: DiffViewProps) {
  const labels = useNodeRendererLabels(() => props.labels);
  const lines = createMemo<readonly DiffLine[]>(() => extractDiffLines(props));
  const [showAll, setShowAll] = createSignal(false);
  const searchQuery = useSearchHighlight();
  // Expand when the active transcript search matches a row past the preview, so the match the
  // search counter reports can be displayed and highlighted. Review-gated diffs never auto-expand.
  const hiddenRowMatchesSearch = createMemo(() => {
    if (props.onFullDiffViewed) return false;
    const all = lines();
    if (all.length <= DIFF_PREVIEW_LINES) return false;
    const q = searchQuery().trim().toLowerCase();
    if (!q) return false;
    for (let i = DIFF_PREVIEW_LINES; i < all.length; i++) {
      if (all[i]!.text.toLowerCase().includes(q)) return true;
    }
    return false;
  });
  const truncated = () => !showAll() && !hiddenRowMatchesSearch() && lines().length > DIFF_PREVIEW_LINES;
  const visibleLines = createMemo(() => (truncated() ? lines().slice(0, DIFF_PREVIEW_LINES) : lines()));

  const stats = createMemo(() => {
    let adds = 0;
    let dels = 0;
    for (const l of lines()) {
      if (l.kind === "add") adds++;
      else if (l.kind === "del") dels++;
    }
    return { adds, dels };
  });

  const [reviewed, setReviewed] = createSignal(false);
  let linesRef: HTMLDivElement | undefined;
  let markBtnRef: HTMLButtonElement | undefined;

  const markReviewed = () => {
    if (reviewed()) return;
    const shouldKeepFocus = typeof document !== "undefined" && document.activeElement === markBtnRef;
    setReviewed(true);
    props.onFullDiffViewed?.();
    if (shouldKeepFocus) {
      queueMicrotask(() => {
        if (typeof document !== "undefined" && document.activeElement === document.body) {
          linesRef?.focus();
        }
      });
    }
  };

  const checkScrollCompletion = () => {
    // A truncated preview never counts as viewing the full diff; "Mark reviewed" stays explicit.
    if (!linesRef || reviewed() || truncated()) return;
    const fitsInDom = linesRef.clientHeight > 0 && linesRef.scrollHeight <= linesRef.clientHeight + 4;
    const shortInHeadless = linesRef.clientHeight === 0 && lines().length <= 15;
    if (fitsInDom || shortInHeadless) {
      markReviewed();
      return;
    }
    if (linesRef.clientHeight > 0 && linesRef.scrollTop + linesRef.clientHeight >= linesRef.scrollHeight - 4) {
      markReviewed();
    }
  };

  createEffect(() => {
    void lines();
    void props.reviewKey;
    setReviewed(false);
    setShowAll(false);
    const raf = requestAnimationFrame(() => checkScrollCompletion());
    onCleanup(() => cancelAnimationFrame(raf));
  });

  const splitHeaderPath = createMemo(() => {
    const full = props.path ?? "diff";
    const lastSep = Math.max(full.lastIndexOf("/"), full.lastIndexOf("\\"));
    if (lastSep < 0) return { dir: "", file: full };
    return { dir: full.slice(0, lastSep + 1), file: full.slice(lastSep + 1) };
  });

  return (
    <Show when={lines().length > 0}>
      <div class="diff-view" data-component="diff-view">
        <Show when={!props.hideHeader || (props.onFullDiffViewed && !reviewed())}>
          <div class="diff-header">
            <span class="diff-header-path" title={stripBidiControls(props.path ?? "diff")}>
              <SplitHighlightPath
                dir={splitHeaderPath().dir}
                file={splitHeaderPath().file}
                dirClass="diff-header-dir"
                fileClass="diff-header-file"
              />
            </span>
            <span class="diff-header-meta" style={{ display: "flex", "align-items": "center", gap: "8px" }}>
              <span>
                +{stats().adds} / -{stats().dels}
              </span>
              <Show when={props.onFullDiffViewed && !reviewed()}>
                <button ref={markBtnRef} type="button" class="btn btn-ghost btn-sm" onClick={markReviewed}>
                  {labels().markReviewed}
                </button>
              </Show>
            </span>
          </div>
        </Show>
        <div
          ref={linesRef}
          class="diff-lines"
          role="region"
          tabIndex={0}
          aria-label={formatNodeLabel(labels().diffLinesAria, {
            path: stripBidiControls(props.path ?? "file"),
          })}
          onScroll={checkScrollCompletion}
        >
          <For each={visibleLines()}>
            {(line) => (
              <div class={`diff-line ${line.kind}`}>
                <span class="diff-gutter">{line.gutter}</span>
                <span><BidiText text={line.text} /></span>
              </div>
            )}
          </For>
        </div>
        <Show when={truncated()}>
          <button
            type="button"
            class="btn btn-ghost btn-sm diff-show-all"
            onClick={() => {
              setShowAll(true);
              requestAnimationFrame(() => checkScrollCompletion());
            }}
          >
            {formatNodeLabel(labels().showAllLines, {
              total: lines().length,
              more: lines().length - DIFF_PREVIEW_LINES,
            })}
          </button>
        </Show>
      </div>
    </Show>
  );
}
