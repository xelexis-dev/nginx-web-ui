/**
 * One display rule for every time a person reads (DESIGN.md «Time»): the installation's zone,
 * `2026-12-02 11:04:23` (24-hour), and the instant's UTC offset as the label (`UTC+9`, `UTC`,
 * `UTC+5:30`). Values that leave the screen stay ISO-8601 UTC and do not come through here.
 *
 * A zone is an IANA name (`Asia/Seoul`) or a fixed offset in this module's own label form
 * (`UTC+9`): `resolveTimeZone` produces the second when the container `TZ` is a POSIX string that
 * Node understands but `Intl` rejects (`KST-9`).
 */

export type TimeValue = string | number | Date;

/** `seconds` 2026-12-02 11:04:23 · `minutes` 2026-12-02 11:04 · `date` 2026-12-02 · `time` 11:04 · `timeSeconds` 11:04:23 · `monthDay` 12-02 */
export type TimePrecision = "seconds" | "minutes" | "date" | "time" | "timeSeconds" | "monthDay";

const FIXED = /^UTC([+-])(\d{1,2})(?::(\d{2}))?$/;

interface Parts { year: string; month: string; day: string; hour: string; minute: string; second: string; offset: number }

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(zone: string): Intl.DateTimeFormat {
  let fmt = formatters.get(zone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat("en-US", {
      timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23", timeZoneName: "longOffset",
    });
    formatters.set(zone, fmt);
  }
  return fmt;
}

function fixedOffset(zone: string): number | undefined {
  const m = FIXED.exec(zone);
  if (!m) return undefined;
  return (m[1] === "-" ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3] ?? 0));
}

/** `GMT+09:00` → 540, `GMT` → 0. */
function parseOffset(text: string): number {
  const m = /([+-])(\d{2}):?(\d{2})?/.exec(text);
  return m ? (m[1] === "-" ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3] ?? 0)) : 0;
}

function toMs(value: TimeValue): number {
  return value instanceof Date ? value.getTime() : typeof value === "number" ? value : Date.parse(value);
}

function parts(ms: number, zone: string): Parts {
  const fixed = fixedOffset(zone);
  const at = fixed === undefined ? ms : ms + fixed * 60_000;
  const out: Record<string, string> = {};
  for (const p of formatter(fixed === undefined ? zone : "UTC").formatToParts(new Date(at))) out[p.type] = p.value;
  return {
    year: out.year!, month: out.month!, day: out.day!, hour: out.hour!, minute: out.minute!, second: out.second!,
    offset: fixed ?? parseOffset(out.timeZoneName ?? ""),
  };
}

function label(offset: number): string {
  if (offset === 0) return "UTC";
  const abs = Math.abs(offset);
  const minutes = abs % 60;
  return `UTC${offset < 0 ? "-" : "+"}${Math.floor(abs / 60)}${minutes ? `:${String(minutes).padStart(2, "0")}` : ""}`;
}

/** The text a person reads, without the zone label. An unreadable value gives `—`. */
export function formatTime(value: TimeValue, zone: string, precision: TimePrecision = "seconds"): string {
  const ms = toMs(value);
  if (!Number.isFinite(ms)) return "—";
  const p = parts(ms, zone);
  const date = `${p.year}-${p.month}-${p.day}`;
  switch (precision) {
    case "seconds": return `${date} ${p.hour}:${p.minute}:${p.second}`;
    case "minutes": return `${date} ${p.hour}:${p.minute}`;
    case "date": return date;
    case "time": return `${p.hour}:${p.minute}`;
    case "timeSeconds": return `${p.hour}:${p.minute}:${p.second}`;
    case "monthDay": return `${p.month}-${p.day}`;
  }
}

/** The instant's UTC offset in the zone: `UTC+9`, `UTC` (never `GMT+0`), `UTC+5:30`, `UTC-3:30`. */
export function zoneLabel(value: TimeValue, zone: string): string {
  const ms = toMs(value);
  return label(Number.isFinite(ms) ? parts(ms, zone).offset : 0);
}

/** Text and label together, for sentences, dialogs, `title` and mail: `2026-12-02 11:04 UTC+9`. */
export function formatTimeWithZone(value: TimeValue, zone: string, precision: TimePrecision = "seconds"): string {
  const text = formatTime(value, zone, precision);
  return text === "—" ? text : `${text} ${zoneLabel(value, zone)}`;
}

const RELATIVE: readonly [limitSec: number, divisor: number, unit: string][] = [
  [60, 1, "초"], [3_600, 60, "분"], [86_400, 3_600, "시간"], [2_592_000, 86_400, "일"], [31_536_000, 2_592_000, "개월"], [Infinity, 31_536_000, "년"],
];
// The words Intl.RelativeTimeFormat("ko", { numeric: "auto" }) uses for the values the table above can reach.
const RELATIVE_WORDS: Readonly<Record<string, string>> = { "0초": "지금", "1일": "어제", "2일": "그저께", "1개월": "지난달", "1년": "작년" };

/**
 * A relative form without a zone label, written as the former Intl `numeric: "auto"` output:
 * `지금`, `59초 전`, `2분 전`, `60분 전`, `어제`, `그저께`, `지난달`, `작년`, `2년 전`. Seconds and each unit round;
 * a future value reads `지금`, an unreadable one `—`.
 */
export function formatRelative(value: TimeValue, now: TimeValue): string {
  const ms = toMs(value), nowMs = toMs(now);
  if (!Number.isFinite(ms) || !Number.isFinite(nowMs)) return "—";
  const sec = Math.max(0, Math.round((nowMs - ms) / 1000));
  const [, divisor, unit] = RELATIVE.find(([limit]) => sec < limit)!;
  const n = Math.round(sec / divisor);
  return RELATIVE_WORDS[`${n}${unit}`] ?? `${n}${unit} 전`;
}

/**
 * The label a column head carries: the one offset every listed value shares. A list that spans a
 * daylight-saving change (or is empty) gives `undefined`, and each value then carries its own label.
 */
export function sharedZoneLabel(values: Iterable<TimeValue | null | undefined>, zone: string): string | undefined {
  let shared: string | undefined;
  for (const value of values) {
    if (value === null || value === undefined || !Number.isFinite(toMs(value))) continue;
    const own = zoneLabel(value, zone);
    if (shared === undefined) shared = own;
    else if (shared !== own) return undefined;
  }
  return shared;
}

/**
 * The installation's zone from the container `TZ`. Unset or empty → `UTC`. A name `Intl` accepts is
 * kept as written (Node canonicalises `Asia/Kolkata` to `Asia/Calcutta`; the settings screen shows
 * what the operator set). Anything else that Node still applies to its own clock (a POSIX string
 * such as `KST-9`) becomes the fixed offset of that clock now, `localOffsetMinutes` being
 * `-new Date().getTimezoneOffset()`. A `TZ` of `UTC+9` is POSIX for nine hours *behind* UTC, so it
 * goes the same way and is not read as this module's fixed form.
 * shortcut: a POSIX string with daylight-saving rules keeps today's offset all year; such values are rare (the image maps any `TZ` without a zoneinfo file to UTC), revisit if one is reported.
 */
export function resolveTimeZone(tz: string | undefined, localOffsetMinutes: number): string {
  const name = tz?.trim();
  if (!name) return "UTC";
  try {
    formatter(name);
    return name;
  } catch {
    return label(Math.round(localOffsetMinutes) || 0);
  }
}
