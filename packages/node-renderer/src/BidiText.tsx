import { For } from "solid-js";
import { splitBidiBalancedRuns, stripBidiControls } from "./core/bidi";

const BIDI_EXPLICIT_TEST_RE = /[\u202A-\u202E\u2066-\u2069]/;

/**
 * Append bidi-balanced text directly to a DOM node without creating reactive observers.
 */
export function appendBidiBalancedText(parent: Node, text: string): void {
  if (!text) return;
  if (!BIDI_EXPLICIT_TEST_RE.test(text)) {
    parent.appendChild(document.createTextNode(text));
    return;
  }
  for (const run of splitBidiBalancedRuns(text)) {
    if (run.isolated) {
      const bdi = document.createElement("bdi");
      bdi.textContent = run.text;
      parent.appendChild(bdi);
    } else {
      parent.appendChild(document.createTextNode(run.text));
    }
  }
}

/**
 * Render text with per-line bidi balance and `<bdi>` isolation on explicit bidi controls.
 */
export function BidiText(props: { text: string }) {
  return (
    <>
      {!BIDI_EXPLICIT_TEST_RE.test(props.text) ? (
        props.text
      ) : (
        <For each={splitBidiBalancedRuns(props.text)}>
          {(run) => (run.isolated ? <bdi>{run.text}</bdi> : run.text)}
        </For>
      )}
    </>
  );
}

/**
 * Render an untrusted label/path with dangerous bidi controls stripped and `<bdi>` isolation.
 */
export function BidiLabel(props: { text: string; class?: string; title?: string }) {
  const safe = () => stripBidiControls(props.text);
  return (
    <bdi class={props.class} title={props.title ? stripBidiControls(props.title) : undefined}>
      {safe()}
    </bdi>
  );
}
