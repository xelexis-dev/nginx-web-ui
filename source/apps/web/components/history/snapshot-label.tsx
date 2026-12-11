"use client";

import { readSnapshotLabel } from "@repo/presentation/snapshot-label";
import { useTimeZone } from "@/components/time/time";

/** A snapshot's 「라벨」 as read by DESIGN.md §1.3 «Snapshot names», in the installation's zone like `<Time>`. */
export function SnapshotLabel({ label }: { label: string | null }) {
  return <>{readSnapshotLabel(label, useTimeZone())}</>;
}
