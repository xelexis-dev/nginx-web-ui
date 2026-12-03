import { expect, it } from "vitest";
import { auditDiff } from "./audit-diff";

it("keeps before and after line numbers and ignores an added trailing comma", () => {
  const result = auditDiff('[\n  "a"\n]', '[\n  "a",\n  "b"\n]')!;
  expect(result).toMatchObject({ added: 1, removed: 0, folded: false });
  expect(result.lines).toEqual([
    { kind: "context", oldLine: 1, newLine: 1, text: "[" },
    { kind: "context", oldLine: 2, newLine: 2, text: '  "a",' },
    { kind: "added", newLine: 3, text: '  "b"' },
    { kind: "context", oldLine: 3, newLine: 4, text: "]" },
  ]);
  expect(auditDiff('[\n  "a",\n  "b"\n]', '[\n  "a"\n]')).toMatchObject({ added: 0, removed: 1 });
});

it("emphasizes only the changed words of lines with the same property", () => {
  const before = '  "rule": "default relay locally",';
  const after = '  "rule": "default forward locally",';
  const lines = auditDiff(before, after)!.lines;
  expect(lines.map((line) => line.text.slice(...line.emphasis!))).toEqual(["relay", "forward"]);
  expect(auditDiff(before, after.replace("rule", "other"))!.lines.every((line) => !line.emphasis)).toBe(true);
});

it("represents one missing side as all additions or all removals", () => {
  expect(auditDiff(null, "first\nsecond")).toMatchObject({
    added: 2, removed: 0, lines: [{ kind: "added", newLine: 1 }, { kind: "added", newLine: 2 }],
  });
  expect(auditDiff("first\nsecond", null)).toMatchObject({
    added: 0, removed: 2, lines: [{ kind: "removed", oldLine: 1 }, { kind: "removed", oldLine: 2 }],
  });
  expect(auditDiff(null, null)).toBeNull();
});

it.each([7, 8])("folds a hidden run of %s lines only when it reaches eight", (hidden) => {
  const gap = Array.from({ length: hidden + 6 }, (_, index) => `line ${index}`);
  const result = auditDiff(["before", ...gap, "old"].join("\n"), ["after", ...gap, "new"].join("\n"))!;
  expect(result.folded).toBe(hidden === 8);
  expect(result.hunks.map((hunk) => hunk.map((line) => line.text))).toEqual(hidden === 8
    ? [["before", "after", ...gap.slice(0, 3)], [...gap.slice(-3), "old", "new"]]
    : [result.lines.map((line) => line.text)]);
  expect(auditDiff(gap.join("\n"), gap.join("\n"))?.folded).toBe(false);
});

it("uses the raw fallback when either size limit is reached", () => {
  expect(auditDiff("line\n".repeat(2000), "after")).toBeNull();
  expect(auditDiff("a".repeat(256 * 1024 + 1), null)).toBeNull();
  expect(auditDiff("line\n".repeat(1998), "after")).not.toBeNull();
});
