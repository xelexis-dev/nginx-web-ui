import { describe, expect, it } from "vitest";
import { formatRelative, formatTime, formatTimeWithZone, resolveTimeZone, sharedZoneLabel, zoneLabel } from "./time";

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

describe("formatRelative", () => {
  const now = Date.parse(AT);
  const ago = (sec: number) => formatRelative(now - sec * 1000, now);
  it("writes the former Intl wording at each boundary: rounded units and the auto words", () => {
    expect(ago(0)).toBe("지금");
    expect(ago(0.4)).toBe("지금");
    expect(ago(0.5)).toBe("1초 전");
    expect(ago(59)).toBe("59초 전");
    expect(ago(59.6)).toBe("1분 전");
    expect(ago(89)).toBe("1분 전");
    expect(ago(90)).toBe("2분 전");
    expect(ago(3_599)).toBe("60분 전");
    expect(ago(3_600)).toBe("1시간 전");
    expect(ago(86_399)).toBe("24시간 전");
    expect(ago(86_400)).toBe("어제");
    expect(ago(129_599)).toBe("어제");
    expect(ago(129_600)).toBe("그저께");
    expect(ago(216_000)).toBe("3일 전");
    expect(ago(2_591_999)).toBe("30일 전");
    expect(ago(2_592_000)).toBe("지난달");
    expect(ago(3_888_000)).toBe("2개월 전");
    expect(ago(31_535_999)).toBe("12개월 전");
    expect(ago(31_536_000)).toBe("작년");
    expect(ago(47_304_000)).toBe("2년 전");
  });
  it("equals the former node-list Intl output over a sweep of offsets", () => {
    // The node list's former formatter (Intl.RelativeTimeFormat "ko", numeric "auto"), with now passed in.
    const units: [number, number, Intl.RelativeTimeFormatUnit][] = [[60, 1, "second"], [3_600, 60, "minute"], [86_400, 3_600, "hour"], [2_592_000, 86_400, "day"], [31_536_000, 2_592_000, "month"]];
    const rtf = new Intl.RelativeTimeFormat("ko", { numeric: "auto" });
    const former = (ms: number) => {
      const diffSec = Math.max(0, Math.round((now - ms) / 1000));
      for (const [limitSec, divisor, unit] of units) if (diffSec < limitSec) return rtf.format(-Math.round(diffSec / divisor), unit);
      return rtf.format(-Math.round(diffSec / 31_536_000), "year");
    };
    const offsets: number[] = [];
    for (let ms = -5_000; ms <= 4_000_000; ms += 250) offsets.push(ms);
    for (let s = 4_000; s <= 400_000; s += 61) offsets.push(s * 1000, s * 1000 + 499, s * 1000 + 500);
    for (let s = 400_000; s <= 40_000_000; s += 3_593) offsets.push(s * 1000);
    for (let s = 40_000_000; s <= 400_000_000; s += 86_399) offsets.push(s * 1000);
    for (const [limit, divisor] of units) for (const s of [limit - 1, limit, limit + 1, divisor * 1.5 - 1, divisor * 1.5, divisor * 2.5]) offsets.push(s * 1000);
    const differ = offsets.filter((o) => formatRelative(now - o, now) !== former(now - o)).map((o) => `${o}: ${formatRelative(now - o, now)} ≠ ${former(now - o)}`);
    expect(offsets.length).toBeGreaterThan(30_000);
    expect(differ).toEqual([]);
  });
  it("reads a future value as now and an unreadable one as —", () => {
    expect(ago(-30)).toBe("지금");
    expect(formatRelative("not a time", now)).toBe("—");
    expect(formatRelative(AT, AT)).toBe("지금");
  });
});
