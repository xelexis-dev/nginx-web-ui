import { formatTime } from "./time";

/**
 * An apply snapshot's 「라벨」 as a person reads it (DESIGN.md §1.3 «Snapshot names»). The forms the server writes
 * when no label is given are read; only exact matches are, so a typed label shows exactly as stored.
 *
 * - `apply @ <ISO UTC ms>` → `적용`
 * - `apply via gateway:<name>` → `적용 · <name>`
 * - `rollback ← <label>` → `롤백 ← ` and that label read the same way, where `apply @ <ISO>` becomes its time to
 *   the minute in `zone`, with no zone label (a time used as a name)
 * - none (`null` or blank) → `—`
 */
export function readSnapshotLabel(label: string | null, zone: string): string {
  // Each repeated rollback adds a prefix; count them in a loop so a long chain cannot exhaust the stack.
  const text = label ?? "";
  let start = 0;
  while (text.startsWith(ROLLBACK, start)) start += ROLLBACK.length;
  const depth = start / ROLLBACK.length;
  return "롤백 ← ".repeat(depth) + read(text.slice(start), zone, depth > 0);
}

const APPLY_AT = /^apply @ (\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z)$/;
const VIA_GATEWAY = "apply via gateway:";
const ROLLBACK = "rollback ← ";

/** One label with no rollback prefix left. */
function read(label: string, zone: string, inRollback: boolean): string {
  if (!label.trim()) return "—";
  const iso = APPLY_AT.exec(label)?.[1];
  if (iso && isExactInstant(iso)) return inRollback ? formatTime(iso, zone, "minutes") : "적용";
  if (label.startsWith(VIA_GATEWAY) && label.length > VIA_GATEWAY.length) return `적용 · ${label.slice(VIA_GATEWAY.length)}`;
  return label;
}

/** `Date.parse` rolls `02-30` over to March; only a value that reads back unchanged is a real instant. */
function isExactInstant(iso: string): boolean {
  const ms = Date.parse(iso);
  return Number.isFinite(ms) && new Date(ms).toISOString() === iso;
}
