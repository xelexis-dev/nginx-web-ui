"use client";

import { createContext, useContext, useState, type ReactNode } from "react";
import { formatTime, formatTimeWithZone, resolveTimeZone, sharedZoneLabel, zoneLabel, type TimePrecision, type TimeValue } from "@repo/presentation/time";
import styles from "./time.module.css";

const TimeZoneContext = createContext<string | undefined>(undefined);

/** The root layout reads the installation's zone per request and hands it down, so SSR and hydration print the same text. */
export function TimeZoneProvider({ zone, children }: { zone: string; children: ReactNode }) {
  return <TimeZoneContext.Provider value={zone}>{children}</TimeZoneContext.Provider>;
}

/** Outside the provider (tests, stories) the process's own TZ stands in: the server's in Node, UTC in a browser. */
export function useTimeZone(): string {
  return useContext(TimeZoneContext)
    ?? resolveTimeZone(typeof process === "undefined" ? undefined : process.env.TZ, -new Date().getTimezoneOffset());
}

/** The zone label (`UTC+9`) after a value or in a column head. `narrow`: only at ≤768, where table heads are hidden. */
export function ZoneSuffix({ text, narrow, small }: { text: string | undefined; narrow?: boolean; small?: boolean }) {
  return text ? <span className={styles.zone} data-narrow={narrow ? "" : undefined} data-small={small ? "" : undefined}>{` ${text}`}</span> : null;
}

/** A column head's label: the offset every value in the column shares; nothing when they differ (daylight saving). */
export function ZoneLabel({ values, small }: { values: readonly (TimeValue | null | undefined)[]; small?: boolean }) {
  return <ZoneSuffix text={sharedZoneLabel(values, useTimeZone())} small={small} />;
}

export interface TimeProps {
  value: TimeValue;
  precision?: TimePrecision;
  /**
   * Where the zone label goes: `after` the value (a lone value, a sentence, a dialog), `narrow` (a table cell
   * whose column head carries it), or `none` (a time used as a name, a date). Dates default to `none`.
   */
  label?: "after" | "narrow" | "none";
  /**
   * The values of this value's group, whose head carries `<ZoneLabel>`. When they share one offset the value takes
   * `label` (default `narrow`: a table head hidden at ≤768; pass `none` under a heading shown at every width);
   * otherwise each value carries its own label.
   */
  column?: readonly (TimeValue | null | undefined)[];
  /** Text shown instead of the formatted value (a relative form); `datetime` and `title` stay exact. */
  children?: ReactNode;
  className?: string;
}

/** When a value shown only once appeared, by this browser's clock: the answer that carries it has no time. Mount it with the value. */
export function ShownNow() {
  const [at] = useState(() => new Date());
  return <><Time value={at} precision="time" label="none" /> 보여 줌</>;
}

/** `<time datetime title>`: ISO UTC for machines, the installation-zone text for people, seconds and offset on hover. */
export function Time({ value, precision = "seconds", label, column, children, className }: TimeProps) {
  const zone = useTimeZone();
  const text = formatTime(value, zone, precision);
  if (text === "—") return <>{children ?? text}</>;
  const place = column ? (sharedZoneLabel(column, zone) ? label ?? "narrow" : "after")
    : label ?? (precision === "date" || precision === "monthDay" ? "none" : "after");
  return (
    <time className={className} dateTime={new Date(value).toISOString()} title={formatTimeWithZone(value, zone)}>
      {children ?? text}
      {place !== "none" && <ZoneSuffix text={zoneLabel(value, zone)} narrow={place === "narrow"} />}
    </time>
  );
}
