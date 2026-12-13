export interface DiffLine {
  readonly type: "context" | "add" | "del";
  readonly content: string;
  readonly oldLineNumber: number | null;
  readonly newLineNumber: number | null;
}

export interface DiffHunk {
  readonly header: string;
  readonly oldStart: number;
  readonly oldLines: number;
  readonly newStart: number;
  readonly newLines: number;
  readonly lines: ReadonlyArray<DiffLine>;
}

const HUNK_HEADER_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/u;

/**
 * Parses a unified diff patch string into structured hunks with exact old/new line numbers.
 */
export function parseUnifiedPatch(patch: string): DiffHunk[] {
  if (!patch.trim()) return [];
  const rawLines = patch.split(/\r?\n/u);
  const hunks: DiffHunk[] = [];

  let current:
    | {
        header: string;
        oldStart: number;
        oldLines: number;
        newStart: number;
        newLines: number;
        lines: DiffLine[];
      }
    | undefined;
  let oldLine = 0;
  let newLine = 0;

  for (const line of rawLines) {
    const match = HUNK_HEADER_RE.exec(line);
    if (match) {
      if (current) hunks.push(current);
      const oldStart = Number(match[1]);
      const oldLines = match[2] !== undefined ? Number(match[2]) : 1;
      const newStart = Number(match[3]);
      const newLines = match[4] !== undefined ? Number(match[4]) : 1;
      oldLine = oldStart;
      newLine = newStart;
      current = {
        header: line,
        oldStart,
        oldLines,
        newStart,
        newLines,
        lines: [],
      };
      continue;
    }

    if (!current) continue;
    if (line.startsWith("\\ No newline at end of file")) continue;

    if (line.startsWith("+")) {
      current.lines.push({
        type: "add",
        content: line.slice(1),
        oldLineNumber: null,
        newLineNumber: newLine++,
      });
    } else if (line.startsWith("-")) {
      current.lines.push({
        type: "del",
        content: line.slice(1),
        oldLineNumber: oldLine++,
        newLineNumber: null,
      });
    } else if (line.startsWith(" ")) {
      current.lines.push({
        type: "context",
        content: line.slice(1),
        oldLineNumber: oldLine++,
        newLineNumber: newLine++,
      });
    }
  }

  if (current) hunks.push(current);
  return hunks;
}
