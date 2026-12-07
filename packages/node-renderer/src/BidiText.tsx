import { createContext, For, useContext, type Accessor, type JSX } from "solid-js";
import { splitBidiBalancedRuns, stripBidiControls } from "./core/bidi";

const BIDI_EXPLICIT_TEST_RE = /[\u202A-\u202E\u2066-\u2069]/;

const defaultHighlightQuery: Accessor<string> = () => "";
const SearchHighlightContext = createContext<Accessor<string>>(defaultHighlightQuery);

export function SearchHighlightProvider(props: {
  query: string | Accessor<string>;
  children: JSX.Element;
}) {
  const getter: Accessor<string> = () =>
    typeof props.query === "function" ? props.query() : props.query;
  return (
    <SearchHighlightContext.Provider value={getter}>
      {props.children}
    </SearchHighlightContext.Provider>
  );
}

export function useSearchHighlight(): Accessor<string> {
  return useContext(SearchHighlightContext);
}

export interface SearchHighlightSegment {
  text: string;
  matched: boolean;
}

export interface SplitSearchHighlightSegment extends SearchHighlightSegment {
  splitRole?: "start" | "cont";
}

function splitMultiSearchHighlightSegments(
  parts: readonly string[],
  rawQuery: string | undefined | null,
): SplitSearchHighlightSegment[][] {
  const q = rawQuery?.trim() ?? "";
  const combined = parts.join("");
  if (!q || !combined) {
    return parts.map((p) => (p ? [{ text: p, matched: false }] : []));
  }
  const lowerCombined = combined.toLowerCase();
  const lowerQuery = q.toLowerCase();
  const buckets: SplitSearchHighlightSegment[][] = parts.map(() => []);
  const boundaries: number[] = [];
  let offset = 0;
  for (const p of parts) {
    boundaries.push(offset);
    offset += p.length;
  }

  const pushRange = (start: number, end: number, matched: boolean) => {
    if (start >= end) return;
    let firstPart = true;
    for (let i = 0; i < parts.length; i += 1) {
      const pStart = boundaries[i]!;
      const pEnd = pStart + parts[i]!.length;
      const ovStart = Math.max(start, pStart);
      const ovEnd = Math.min(end, pEnd);
      if (ovStart >= ovEnd) continue;
      if (firstPart) {
        const continuesPastPart = end > pEnd;
        buckets[i]!.push({
          text: combined.slice(ovStart, ovEnd),
          matched,
          ...(matched && continuesPastPart ? { splitRole: "start" as const } : {}),
        });
        firstPart = false;
      } else {
        buckets[i]!.push({
          text: combined.slice(ovStart, ovEnd),
          matched,
          ...(matched ? { splitRole: "cont" as const } : {}),
        });
      }
    }
  };

  let pos = 0;
  while (pos < combined.length) {
    const idx = lowerCombined.indexOf(lowerQuery, pos);
    if (idx < 0) {
      pushRange(pos, combined.length, false);
      break;
    }
    if (idx > pos) {
      pushRange(pos, idx, false);
    }
    pushRange(idx, idx + q.length, true);
    pos = idx + q.length;
  }

  return buckets;
}

/**
 * Split a `(dir, file)` pair into highlighted segments while matching `rawQuery`
 * across the combined `dir + file` boundary.
 */
export function splitDualSearchHighlightSegments(
  dir: string,
  file: string,
  rawQuery: string | undefined | null,
): { dirSegments: SplitSearchHighlightSegment[]; fileSegments: SplitSearchHighlightSegment[] } {
  const [dirSegments, fileSegments] = splitMultiSearchHighlightSegments([dir, file], rawQuery);
  return { dirSegments: dirSegments!, fileSegments: fileSegments! };
}

/** Split `text` into literal and case-insensitive matched segments for inline `<mark>` rendering. */
export function splitSearchHighlightSegments(
  text: string,
  rawQuery: string | undefined | null,
): SearchHighlightSegment[] {
  const q = rawQuery?.trim() ?? "";
  if (!q || !text) return text ? [{ text, matched: false }] : [];
  const lowerText = text.toLowerCase();
  const lowerQuery = q.toLowerCase();
  const out: SearchHighlightSegment[] = [];
  let pos = 0;
  while (pos < text.length) {
    const idx = lowerText.indexOf(lowerQuery, pos);
    if (idx < 0) {
      out.push({ text: text.slice(pos), matched: false });
      break;
    }
    if (idx > pos) {
      out.push({ text: text.slice(pos, idx), matched: false });
    }
    out.push({ text: text.slice(idx, idx + q.length), matched: true });
    pos = idx + q.length;
  }
  return out;
}

function appendPlainWithHighlights(parent: Node, text: string, highlightQuery?: string): void {
  if (!text) return;
  const q = highlightQuery?.trim() ?? "";
  if (!q) {
    parent.appendChild(document.createTextNode(text));
    return;
  }
  for (const seg of splitSearchHighlightSegments(text, q)) {
    if (seg.matched) {
      const mark = document.createElement("mark");
      mark.className = "search-highlight";
      mark.textContent = seg.text;
      parent.appendChild(mark);
    } else if (seg.text) {
      parent.appendChild(document.createTextNode(seg.text));
    }
  }
}

/**
 * Append bidi-balanced text directly to a DOM node without creating reactive observers.
 */
export function appendBidiBalancedText(
  parent: Node,
  text: string,
  highlightQuery?: string,
): void {
  if (!text) return;
  if (!BIDI_EXPLICIT_TEST_RE.test(text)) {
    appendPlainWithHighlights(parent, text, highlightQuery);
    return;
  }
  for (const run of splitBidiBalancedRuns(text)) {
    if (run.isolated) {
      const bdi = document.createElement("bdi");
      appendPlainWithHighlights(bdi, run.text, highlightQuery);
      parent.appendChild(bdi);
    } else {
      appendPlainWithHighlights(parent, run.text, highlightQuery);
    }
  }
}

function renderHighlightedSegments(text: string, query: string): JSX.Element {
  const q = query.trim();
  if (!q || !text.toLowerCase().includes(q.toLowerCase())) {
    return text;
  }
  return (
    <For each={splitSearchHighlightSegments(text, q)}>
      {(seg) =>
        seg.matched ? <mark class="search-highlight">{seg.text}</mark> : seg.text
      }
    </For>
  );
}

/**
 * Render text with per-line bidi balance and `<bdi>` isolation on explicit bidi controls.
 */
export function BidiText(props: { text: string; highlightQuery?: string }) {
  const ctxQuery = useSearchHighlight();
  const q = () => props.highlightQuery ?? ctxQuery();
  return (
    <>
      {!BIDI_EXPLICIT_TEST_RE.test(props.text) ? (
        renderHighlightedSegments(props.text, q())
      ) : (
        <For each={splitBidiBalancedRuns(props.text)}>
          {(run) =>
            run.isolated ? (
              <bdi>{renderHighlightedSegments(run.text, q())}</bdi>
            ) : (
              renderHighlightedSegments(run.text, q())
            )
          }
        </For>
      )}
    </>
  );
}

/**
 * Render an untrusted label/path with dangerous bidi controls stripped and `<bdi>` isolation.
 */
export function BidiLabel(props: {
  text: string;
  class?: string;
  title?: string;
  highlightQuery?: string;
}) {
  const ctxQuery = useSearchHighlight();
  const q = () => props.highlightQuery ?? ctxQuery();
  const safe = () => stripBidiControls(props.text);
  return (
    <bdi class={props.class} title={props.title ? stripBidiControls(props.title) : undefined}>
      {renderHighlightedSegments(safe(), q())}
    </bdi>
  );
}

function renderSplitHighlightSegments(segments: SplitSearchHighlightSegment[]): JSX.Element {
  return (
    <For each={segments}>
      {(seg) =>
        seg.matched ? (
          <mark
            class={seg.splitRole === "cont" ? "search-highlight search-highlight-cont" : "search-highlight"}
            data-split-hl={seg.splitRole}
          >
            {seg.text}
          </mark>
        ) : (
          seg.text
        )
      }
    </For>
  );
}

/**
 * Render a `(dir, file)` (and optional non-shrinking `prefix`) path as siblings
 * while matching search highlights across the combined `prefix + dir + file` string.
 */
export function SplitHighlightPath(props: {
  prefix?: string;
  dir: string;
  file: string;
  prefixClass?: string;
  dirClass?: string;
  fileClass?: string;
  highlightQuery?: string;
}) {
  const ctxQuery = useSearchHighlight();
  const q = () => props.highlightQuery ?? ctxQuery();
  const safePrefix = () => (props.prefix ? stripBidiControls(props.prefix) : "");
  const safeDir = () => stripBidiControls(props.dir);
  const safeFile = () => stripBidiControls(props.file);
  const split = () =>
    splitMultiSearchHighlightSegments([safePrefix(), safeDir(), safeFile()], q());

  return (
    <>
      {safePrefix() ? (
        <span class={props.prefixClass} data-split-prefix="">
          {renderSplitHighlightSegments(split()[0]!)}
        </span>
      ) : null}
      {safeDir() ? (
        <bdi class={props.dirClass} data-split-dir="">
          {renderSplitHighlightSegments(split()[1]!)}
        </bdi>
      ) : null}
      <bdi class={props.fileClass} data-split-file="">
        {renderSplitHighlightSegments(split()[2]!)}
      </bdi>
    </>
  );
}
