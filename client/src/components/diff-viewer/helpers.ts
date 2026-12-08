/** Pure helpers for the DiffViewer. */
import { HUNK_HEADER_RE } from "./constants";

export interface Line {
  kind: "add" | "del" | "ctx" | "hunk" | "meta";
  text: string;
  oldNo?: number;
  newNo?: number;
}

/** Parse unified-diff patch text into renderable lines with old/new line numbers. */
export function parsePatch(patch: string | null | undefined): Line[] {
  if (!patch) return [];
  const out: Line[] = [];
  let oldNo = 0;
  let newNo = 0;
  for (const raw of patch.split("\n")) {
    if (raw.startsWith("@@")) {
      const m = raw.match(HUNK_HEADER_RE);
      if (m) {
        oldNo = parseInt(m[1]!, 10);
        newNo = parseInt(m[2]!, 10);
      }
      out.push({ kind: "hunk", text: raw });
    } else if (raw.startsWith("+")) {
      out.push({ kind: "add", text: raw.slice(1), newNo });
      newNo++;
    } else if (raw.startsWith("-")) {
      out.push({ kind: "del", text: raw.slice(1), oldNo });
      oldNo++;
    } else if (raw.startsWith(" ")) {
      out.push({ kind: "ctx", text: raw.slice(1), oldNo, newNo });
      oldNo++;
      newNo++;
    } else if (raw.startsWith("\\ ")) {
      // Git's missing-newline marker carries no old or new line number.
      out.push({ kind: "meta", text: raw });
    }
  }
  return out;
}

/** A file to open in the diff and the new-side line to scroll to (SPEC-2026-12-08-pr-brief,
    AC-43 to AC-45). Without a line, the file card itself is the target. */
export interface DiffTarget {
  path: string;
  line?: number;
}

/** Identity of a target by value, so that a re-created object with the same file and line is
    handled once. */
export function diffTargetKey(target: DiffTarget): string {
  return `${target.path}\n${target.line ?? ""}`;
}

/** Whether a parsed patch renders a row with this new-side line number. */
export function showsNewLine(lines: readonly Line[], line: number): boolean {
  return lines.some((ln) => (ln.kind === "add" || ln.kind === "ctx") && ln.newNo === line);
}
