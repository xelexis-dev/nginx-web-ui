import { describe, expect, it } from "vitest";
import { formatTime, formatTimeWithZone, resolveTimeZone, sharedZoneLabel, zoneLabel } from "./time";

const AT = "2026-12-02T02:04:23Z";

describe("formatTime", () => {
  it("writes each precision in the installation zone, 24-hour", () => {
    expect(formatTime(AT, "Asia/Seoul")).toBe("2026-12-02 11:04:23");
    expect(formatTime(AT, "Asia/Seoul", "minutes")).toBe("2026-12-02 11:04");
    expect(formatTime(AT, "Asia/Seoul", "date")).toBe("2026-12-02");
    expect(formatTime(AT, "Asia/Seoul", "time")).toBe("11:04");
    expect(formatTime(AT, "Asia/Seoul", "timeSeconds")).toBe("11:04:23");
    expect(formatTime(AT, "Asia/Seoul", "monthDay")).toBe("12-02");
    expect(formatTime("2026-12-02T14:30:00Z", "Asia/Seoul")).toBe("2026-12-02 23:30:00");
    expect(formatTime("2026-12-02T15:47:00Z", "Asia/Seoul", "date")).toBe("2026-12-03");
  });

  it("accepts Date, epoch ms and ISO alike, and gives a dash for an unreadable value", () => {
    expect(formatTime(new Date(AT), "UTC")).toBe("2026-12-02 02:04:23");
    expect(formatTime(Date.parse(AT), "UTC")).toBe("2026-12-02 02:04:23");
    expect(formatTime("not a time", "UTC")).toBe("—");
    expect(formatTimeWithZone("not a time", "UTC")).toBe("—");
  });

  it("writes midnight as 00, not 24", () => {
    expect(formatTime("2026-12-01T15:00:00Z", "Asia/Seoul")).toBe("2026-12-02 00:00:00");
  });
});

describe("zoneLabel", () => {
  it.each([
    ["UTC", "UTC"], ["Etc/UTC", "UTC"], ["Europe/London", "UTC"], ["Asia/Seoul", "UTC+9"],
    ["Asia/Kolkata", "UTC+5:30"], ["America/St_Johns", "UTC-3:30"], ["America/New_York", "UTC-5"], ["Europe/Berlin", "UTC+1"],
  ])("labels %s as %s", (zone, expected) => {
    expect(zoneLabel(AT, zone)).toBe(expected);
  });

  it("writes a half-hour zone with its minutes", () => {
    expect(formatTimeWithZone(AT, "Asia/Kolkata", "minutes")).toBe("2026-12-02 07:34 UTC+5:30");
  });

  it("labels each side of a daylight-saving change with its own offset, repeated hour included", () => {
    // Europe/Berlin leaves summer time at 03:00 CEST on 2026-10-25; 02:30 local happens twice.
    expect(formatTimeWithZone("2026-10-25T00:30:00Z", "Europe/Berlin")).toBe("2026-10-25 02:30:00 UTC+2");
    expect(formatTimeWithZone("2026-10-25T01:30:00Z", "Europe/Berlin")).toBe("2026-10-25 02:30:00 UTC+1");
  });
});

describe("sharedZoneLabel", () => {
  it("gives the head label when every value shares one offset", () => {
    expect(sharedZoneLabel([AT, "2026-06-01T00:00:00Z", null], "Asia/Seoul")).toBe("UTC+9");
  });

  it("gives none when a list spans a daylight-saving change, so each value carries its own", () => {
    expect(sharedZoneLabel(["2026-10-25T00:30:00Z", "2026-10-25T01:30:00Z"], "Europe/Berlin")).toBeUndefined();
  });

  it("gives none for an empty list", () => {
    expect(sharedZoneLabel([], "Asia/Seoul")).toBeUndefined();
  });
});

describe("resolveTimeZone", () => {
  it("uses UTC when TZ is unset or empty", () => {
    expect(resolveTimeZone(undefined, 540)).toBe("UTC");
    expect(resolveTimeZone("  ", 540)).toBe("UTC");
    expect(zoneLabel(AT, resolveTimeZone(undefined, 540))).toBe("UTC");
  });

  it("keeps an IANA name as the operator wrote it", () => {
    expect(resolveTimeZone("Asia/Seoul", 0)).toBe("Asia/Seoul");
    expect(resolveTimeZone("Asia/Kolkata", 0)).toBe("Asia/Kolkata");
  });

  it("falls back to the process clock's fixed offset for a non-IANA TZ such as KST-9", () => {
    const zone = resolveTimeZone("KST-9", 540);
    expect(zone).toBe("UTC+9");
    expect(formatTimeWithZone(AT, zone)).toBe("2026-12-02 11:04:23 UTC+9");
    expect(formatTimeWithZone(AT, resolveTimeZone("IST-5:30", 330), "minutes")).toBe("2026-12-02 07:34 UTC+5:30");
  });

  it("reads TZ=UTC+9 the POSIX way (nine hours behind), as Node's own clock does", () => {
    const zone = resolveTimeZone("UTC+9", -540);
    expect(zone).toBe("UTC-9");
    expect(formatTimeWithZone(AT, zone)).toBe("2026-12-01 17:04:23 UTC-9");
  });
});
