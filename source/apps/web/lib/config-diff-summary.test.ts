import { expect, it } from "vitest";
import {
  DIFF_GROUPS,
  diffCounts,
  pendingIntro,
  serverLabel,
  sortedItems,
} from "./config-diff-summary";
import type { ConfigDiff, ItemDiff } from "./config-diff";
const items: ItemDiff[] = ["added", "removed", "changed", "skipped"].map(
  (status, i) => ({
    key: String(i),
    label: String(i),
    status: status as ItemDiff["status"],
    changes: [],
  }),
);
const diff: ConfigDiff = {
  hasChanges: true,
  servers: items,
  streams: [],
  upstreams: [],
};
it("sorts groups and kinds, and counts kept-previous as excluded", () => {
  expect(DIFF_GROUPS).toEqual(["servers", "upstreams", "streams"]);
  expect(sortedItems(items).map((i) => i.status)).toEqual([
    "skipped",
    "changed",
    "removed",
    "added",
  ]);
  expect(
    diffCounts({ ...diff, servers: [{ ...items[2]!, reason: "kept" }] }),
  ).toEqual({ added: 0, changed: 0, removed: 0, skipped: 1 });
});
it("keeps a deleted item a deletion when an earlier apply had refused its last change", () => {
  const deleted = { ...diff, servers: [{ ...items[1]!, reason: "kept" }] };
  expect(diffCounts(deleted)).toEqual({ added: 0, changed: 0, removed: 1, skipped: 0 });
  // Nothing to correct: the next apply deletes it.
  expect(pendingIntro(deleted)).toBeNull();
});
it("splits multi-name server labels at the last colon", () =>
  expect(serverLabel("a b:80")).toEqual({ name: "a b", port: "80" }));
it("only shows the introduction when an operator can retry fully excluded changes", () => {
  const excluded = { ...diff, servers: [items[3]!] };
  expect(pendingIntro(diff)).toBeNull();
  expect(pendingIntro({ ...diff, servers: [] })).toBeNull();
  expect(pendingIntro(excluded, false)).toBeNull();
  expect(pendingIntro(excluded)).toBe(
    "아래 항목은 적용에서 제외돼 있습니다. 표시된 이유를 고친 뒤 다시 적용하세요.",
  );
});
