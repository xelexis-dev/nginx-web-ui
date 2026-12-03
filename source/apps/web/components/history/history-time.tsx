"use client";

import Link from "next/link";
import { formatTime } from "@repo/presentation/time";
import { useTimeZone } from "@/components/time/time";

/** A node snapshot's link: its label, named for screen readers with the snapshot's time in the installation's zone. */
export function NodeHistoryLink({ href, label, iso }: { href: string; label: string | null; iso: string }) {
  const time = formatTime(iso, useTimeZone());
  const visibleLabel = label?.trim() ? label : "—";
  return <Link href={href} aria-label={`${visibleLabel} · ${time}`}>{visibleLabel}</Link>;
}
