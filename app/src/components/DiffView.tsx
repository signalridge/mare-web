import { createMemo, For, Show } from "solid-js";
import { createTwoFilesPatch } from "diff";

export interface DiffViewProps {
  unified?: string;
  oldText?: string;
  newText?: string;
  path?: string;
}

interface DiffLine {
  kind: "add" | "del" | "ctx" | "hunk";
  gutter: string;
  text: string;
}

function parseUnifiedDiff(unified: string): DiffLine[] {
  const lines = unified.split("\n");
  const out: DiffLine[] = [];
  for (const line of lines) {
    if (line.startsWith("--- ") || line.startsWith("+++ ") || line.startsWith("Index:") || line.startsWith("===")) {
      continue;
    }
    if (line.startsWith("@@")) {
      out.push({ kind: "hunk", gutter: "@@", text: line });
    } else if (line.startsWith("+")) {
      out.push({ kind: "add", gutter: "+", text: line.slice(1) });
    } else if (line.startsWith("-")) {
      out.push({ kind: "del", gutter: "-", text: line.slice(1) });
    } else if (line.startsWith("*** ")) {
      out.push({ kind: "hunk", gutter: "*", text: line });
    } else {
      out.push({ kind: "ctx", gutter: " ", text: line.startsWith(" ") ? line.slice(1) : line });
    }
  }
  return out;
}

export function DiffView(props: DiffViewProps) {
  const lines = createMemo<DiffLine[]>(() => {
    if (props.unified) {
      return parseUnifiedDiff(props.unified);
    }
    if (props.oldText !== undefined || props.newText !== undefined) {
      const patch = createTwoFilesPatch(
        props.path ?? "file",
        props.path ?? "file",
        props.oldText ?? "",
        props.newText ?? "",
      );
      return parseUnifiedDiff(patch);
    }
    return [];
  });

  const stats = createMemo(() => {
    let adds = 0;
    let dels = 0;
    for (const l of lines()) {
      if (l.kind === "add") adds++;
      else if (l.kind === "del") dels++;
    }
    return { adds, dels };
  });

  return (
    <Show when={lines().length > 0}>
      <div class="diff-view" data-component="diff-view">
        <div class="diff-header">
          <span>{props.path ?? "diff"}</span>
          <span>
            +{stats().adds} / -{stats().dels}
          </span>
        </div>
        <div class="diff-lines">
          <For each={lines()}>
            {(line) => (
              <div class={`diff-line ${line.kind}`}>
                <span class="diff-gutter">{line.gutter}</span>
                <span>{line.text}</span>
              </div>
            )}
          </For>
        </div>
      </div>
    </Show>
  );
}
