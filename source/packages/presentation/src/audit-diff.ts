interface DiffLine {
  kind: "context" | "removed" | "added";
  text: string;
  oldLine?: number;
  newLine?: number;
  emphasis?: [start: number, end: number];
}

interface AuditDiff {
  lines: DiffLine[];
  hunks: DiffLine[][];
  folded: boolean;
  removed: number;
  added: number;
}

const CONTEXT = 3;
const MIN_FOLD = 8;
// The shared view falls back to raw panes before allocating quadratic storage.
const MAX_LINES = 2_000;
const MAX_LENGTH = 256 * 1_024;

function tokens(text: string) {
  const parts = text.matchAll(/\s+|[^\s"',;]+|["',;]/g);
  return Array.from(parts, (part) => ({ text: part[0], start: part.index }));
}

function emphasize(before: DiffLine, after: DiffLine) {
  const property = /^\s*("(?:[^"\\]|\\.)*"):/;
  const beforeKey = property.exec(before.text)?.[1];
  const afterKey = property.exec(after.text)?.[1];
  if (beforeKey !== afterKey) return;
  const old = tokens(before.text.replace(/,$/, ""));
  const next = tokens(after.text.replace(/,$/, ""));
  let start = 0;
  while (start < old.length && start < next.length && old[start]?.text === next[start]?.text) start++;
  let tail = 0;
  while (tail < old.length - start && tail < next.length - start
    && old[old.length - 1 - tail]?.text === next[next.length - 1 - tail]?.text) tail++;

  for (const [line, parts] of [[before, old], [after, next]] as const) {
    let first = start;
    let last = parts.length - 1 - tail;
    while (first <= last && !parts[first]!.text.trim()) first++;
    while (last >= first && !parts[last]!.text.trim()) last--;
    if (first <= last) {
      line.emphasis = [parts[first]!.start, parts[last]!.start + parts[last]!.text.length];
    }
  }
}

function foldContext(lines: DiffLine[]): Pick<AuditDiff, "hunks" | "folded"> {
  const hunks: DiffLine[][] = [];
  let hunkStart = 0;
  let folded = false;
  for (let start = 0; start < lines.length;) {
    if (lines[start]!.kind !== "context") {
      start++;
      continue;
    }
    let end = start + 1;
    while (end < lines.length && lines[end]!.kind === "context") end++;
    const foldStart = start === 0 ? start : start + CONTEXT;
    const foldEnd = end === lines.length ? end : end - CONTEXT;
    if (foldEnd - foldStart >= MIN_FOLD) {
      if (foldStart > hunkStart) hunks.push(lines.slice(hunkStart, foldStart));
      hunkStart = foldEnd;
      folded = true;
    }
    start = end;
  }
  if (hunkStart < lines.length) hunks.push(lines.slice(hunkStart));
  return { hunks, folded };
}

/** Compares pretty-printed audit values. Null means a missing value or a size-limit fallback. */
export function auditDiff(before: string | null, after: string | null): AuditDiff | null {
  if (before === null && after === null) return null;
  if ((before?.length ?? 0) + (after?.length ?? 0) > MAX_LENGTH) return null;
  const old = before?.split("\n") ?? [];
  const next = after?.split("\n") ?? [];
  if (old.length + next.length > MAX_LINES) return null;

  const normalize = (line: string) => line.replace(/,$/, "");
  const oldKeys = old.map(normalize);
  const newKeys = next.map(normalize);
  const stride = next.length + 1;
  const lcs = new Uint16Array((old.length + 1) * stride);
  for (let i = old.length - 1; i >= 0; i--) {
    for (let j = next.length - 1; j >= 0; j--) {
      const cell = i * stride + j;
      lcs[cell] = oldKeys[i] === newKeys[j]
        ? lcs[cell + stride + 1]! + 1
        : Math.max(lcs[cell + stride]!, lcs[cell + 1]!);
    }
  }

  const lines: DiffLine[] = [];
  let removed = 0;
  let added = 0;
  let i = 0;
  let j = 0;
  while (i < old.length || j < next.length) {
    if (i < old.length && j < next.length && oldKeys[i] === newKeys[j]) {
      lines.push({ kind: "context", oldLine: i + 1, newLine: j + 1, text: next[j]! });
      i++;
      j++;
      continue;
    }
    const omitted: DiffLine[] = [];
    const inserted: DiffLine[] = [];
    while (i < old.length || j < next.length) {
      if (i < old.length && j < next.length && oldKeys[i] === newKeys[j]) break;
      const cell = i * stride + j;
      if (j === next.length || (i < old.length && lcs[cell + stride]! >= lcs[cell + 1]!)) {
        omitted.push({ kind: "removed", oldLine: i + 1, text: old[i]! });
        i++;
      } else {
        inserted.push({ kind: "added", newLine: j + 1, text: next[j]! });
        j++;
      }
    }
    if (omitted.length === inserted.length) {
      omitted.forEach((line, index) => emphasize(line, inserted[index]!));
    }
    removed += omitted.length;
    added += inserted.length;
    lines.push(...omitted, ...inserted);
  }

  const folds = removed || added ? foldContext(lines) : { hunks: [lines], folded: false };
  return { lines, ...folds, removed, added };
}
