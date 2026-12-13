const BIDI_CONTROL_RE = /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;
const BIDI_CONTROL_TEST_RE = /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/;
const BIDI_EXPLICIT_TEST_RE = /[\u202A-\u202E\u2066-\u2069]/;

export interface BidiBalancedRun {
  text: string;
  isolated: boolean;
}

/**
 * Remove Unicode bidirectional control characters (`U+061C`, `U+200E..U+200F`,
 * `U+202A..U+202E`, `U+2066..U+2069`) from untrusted labels/paths to prevent extension spoofing.
 */
export function stripBidiControls(text: string): string {
  if (!text || !BIDI_CONTROL_TEST_RE.test(text)) return text;
  return text.replace(BIDI_CONTROL_RE, "");
}

/**
 * Split text into normal runs and bidi-isolated runs (`<bdi>`) per line, balancing any
 * unterminated embeddings/overrides (`U+202A..U+202E` -> `U+202C`) and isolates
 * (`U+2066..U+2068` -> `U+2069`) before line breaks and token boundaries (UAX #9).
 */
export function splitBidiBalancedRuns(text: string): BidiBalancedRun[] {
  if (!text || !BIDI_EXPLICIT_TEST_RE.test(text)) {
    return text ? [{ text, isolated: false }] : [];
  }

  const runs: BidiBalancedRun[] = [];
  const pushPlain = (chunk: string) => {
    if (!chunk) return;
    const prev = runs[runs.length - 1];
    if (prev && !prev.isolated) {
      prev.text += chunk;
    } else {
      runs.push({ text: chunk, isolated: false });
    }
  };

  const lines = text.split("\n");
  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    const line = lines[lineIdx]!;
    if (line.length > 0) {
      if (!BIDI_EXPLICIT_TEST_RE.test(line)) {
        pushPlain(line);
      } else {
        const stack: Array<"pdf" | "pdi"> = [];
        let plainBuf = "";
        let isoBuf = "";

        for (let i = 0; i < line.length; i++) {
          const code = line.charCodeAt(i);
          const ch = line[i]!;
          const isEmbedOrOverride = code >= 0x202a && code <= 0x202e && code !== 0x202c;
          const isPdf = code === 0x202c;
          const isIsolateStart = code >= 0x2066 && code <= 0x2068;
          const isPdi = code === 0x2069;

          if (isEmbedOrOverride) {
            if (stack.length === 0 && plainBuf) {
              pushPlain(plainBuf);
              plainBuf = "";
            }
            stack.push("pdf");
            isoBuf += ch;
          } else if (isIsolateStart) {
            if (stack.length === 0 && plainBuf) {
              pushPlain(plainBuf);
              plainBuf = "";
            }
            stack.push("pdi");
            isoBuf += ch;
          } else if (isPdf) {
            if (stack.length > 0 && stack[stack.length - 1] === "pdf") {
              stack.pop();
              isoBuf += ch;
              if (stack.length === 0) {
                runs.push({ text: isoBuf, isolated: true });
                isoBuf = "";
              }
            }
            // Stray PDF outside matching embedding/override is dropped.
          } else if (isPdi) {
            const pdiIdx = stack.lastIndexOf("pdi");
            if (pdiIdx >= 0) {
              while (stack.length - 1 > pdiIdx) {
                const top = stack.pop();
                isoBuf += top === "pdf" ? "\u202c" : "\u2069";
              }
              stack.pop();
              isoBuf += ch;
              if (stack.length === 0) {
                runs.push({ text: isoBuf, isolated: true });
                isoBuf = "";
              }
            }
            // Stray PDI outside matching isolate is dropped.
          } else if (stack.length > 0) {
            isoBuf += ch;
          } else {
            plainBuf += ch;
          }
        }

        if (stack.length > 0) {
          while (stack.length > 0) {
            const top = stack.pop();
            isoBuf += top === "pdf" ? "\u202c" : "\u2069";
          }
          runs.push({ text: isoBuf, isolated: true });
        }
        if (plainBuf) {
          pushPlain(plainBuf);
        }
      }
    }

    if (lineIdx < lines.length - 1) {
      pushPlain("\n");
    }
  }

  return runs;
}
