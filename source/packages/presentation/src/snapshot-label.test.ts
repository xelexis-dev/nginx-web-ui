import { describe, expect, it } from "vitest";
import { readSnapshotLabel } from "./snapshot-label";

const SEOUL = "Asia/Seoul";

describe("readSnapshotLabel", () => {
  it.each([
    ["apply @ 2026-12-03T11:41:09.230Z", "적용"],
    ["apply via gateway:gw-seoul", "적용 · gw-seoul"],
    ["rollback ← apply @ 2026-12-03T11:41:09.230Z", "롤백 ← 2026-12-03 20:41"],
    ["rollback ← apply via gateway:gw-seoul", "롤백 ← 적용 · gw-seoul"],
    ["rollback ← 3f2a91c0", "롤백 ← 3f2a91c0"],
    ["배포 전 점검", "배포 전 점검"],
    ["rollback ← 배포 전 점검", "롤백 ← 배포 전 점검"],
  ])("reads %s as %s", (stored, shown) => {
    expect(readSnapshotLabel(stored, SEOUL)).toBe(shown);
  });

  it("reads a nested rollback down to the source apply, still to the minute", () => {
    expect(readSnapshotLabel("rollback ← rollback ← apply @ 2026-12-03T11:41:09.230Z", SEOUL))
      .toBe("롤백 ← 롤백 ← 2026-12-03 20:41");
    expect(readSnapshotLabel("rollback ← rollback ← apply via gateway:gw-seoul", SEOUL))
      .toBe("롤백 ← 롤백 ← 적용 · gw-seoul");
  });

  it.each([
    "apply @ preview-recent-100",
    "apply @ 2026-13-40T00:00:00.000Z",
    "apply @ 2026-02-30T00:00:00.000Z",
    "apply @ 2026-12-03T11:41:09Z",
    "apply @ 2026-12-03T11:41:09.230Z extra",
    " apply @ 2026-12-03T11:41:09.230Z",
    "apply via gateway:",
    "apply via null",
    "apply via user:ops",
  ])("leaves the look-alike %j exactly as stored", (stored) => {
    expect(readSnapshotLabel(stored, SEOUL)).toBe(stored);
    expect(readSnapshotLabel(`rollback ← ${stored}`, SEOUL)).toBe(`롤백 ← ${stored}`);
  });

  it("reads a 20,000-level rollback chain without exhausting the stack", () => {
    const depth = 20_000;
    const shown = readSnapshotLabel(`${"rollback ← ".repeat(depth)}apply @ 2026-12-03T11:41:09.230Z`, SEOUL);
    expect(shown).toBe(`${"롤백 ← ".repeat(depth)}2026-12-03 20:41`);
    expect(readSnapshotLabel("rollback ← ".repeat(depth), SEOUL)).toBe(`${"롤백 ← ".repeat(depth)}—`);
  });

  it("shows none as a dash, also as a rollback's empty source", () => {
    expect(readSnapshotLabel(null, SEOUL)).toBe("—");
    expect(readSnapshotLabel("", SEOUL)).toBe("—");
    expect(readSnapshotLabel("  ", SEOUL)).toBe("—");
    expect(readSnapshotLabel("rollback ← ", SEOUL)).toBe("롤백 ← —");
  });

  it("reads the source time in the screen's zone, without a zone label, across a daylight-saving change", () => {
    // Europe/Berlin leaves summer time on 2026-10-25; 02:30 local happens twice.
    expect(readSnapshotLabel("rollback ← apply @ 2026-10-25T00:30:00.000Z", "Europe/Berlin")).toBe("롤백 ← 2026-10-25 02:30");
    expect(readSnapshotLabel("rollback ← apply @ 2026-10-25T01:30:00.000Z", "Europe/Berlin")).toBe("롤백 ← 2026-10-25 02:30");
    expect(readSnapshotLabel("rollback ← apply @ 2026-07-01T10:00:00.000Z", "Europe/Berlin")).toBe("롤백 ← 2026-07-01 12:00");
    expect(readSnapshotLabel("rollback ← apply @ 2026-12-03T11:41:09.230Z", "UTC")).toBe("롤백 ← 2026-12-03 11:41");
    expect(readSnapshotLabel("apply @ 2026-10-25T00:30:00.000Z", "Europe/Berlin")).toBe("적용");
  });
});
