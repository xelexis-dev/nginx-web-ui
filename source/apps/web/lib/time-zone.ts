import { resolveTimeZone } from "@repo/presentation/time";

/**
 * The installation's zone: the web process's `TZ` (the container's, UTC when unset), read at request time.
 * The root layout calls `connection()` first, so no page bakes the builder's zone in at build time.
 */
export function installationTimeZone(): string {
  return resolveTimeZone(process.env.TZ, -new Date().getTimezoneOffset());
}
