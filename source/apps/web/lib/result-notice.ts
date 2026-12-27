"use client";

import { useEffect, useSyncExternalStore } from "react";
import type { Role } from "@repo/contracts";
import { userName } from "./user-name";

/** What a command did, told once on the page its answer leads to. */
export type ResultNotice =
  /** `unchanged`: nothing else was edited, so the nginx configuration is the same. */
  | { kind: "server-converted"; unchanged: boolean }
  | { kind: "user-approved"; name: string; role: Role }
  | { kind: "user-rejected"; name: string }
  /** Nothing changed: the person was approved, rejected or deleted before this command came. */
  | { kind: "user-already-handled" };

// Memory of this document only: a reload, another tab or a copied address never repeats it.
let current: { path: string; notice: ResultNotice } | null = null;
const listeners = new Set<() => void>();

function set(next: typeof current) {
  if (current === next) return;
  current = next;
  for (const listener of listeners) listener();
}

export function announceResult(redirectTo: string, notice: ResultNotice) {
  // `usePathname()` returns the path as the URL parser writes it.
  set({ path: new URL(redirectTo, "https://ui.invalid").pathname, notice });
}

export function clearResult() {
  set(null);
}

export function resultNoticeOn(pathname: string): ResultNotice | null {
  return current?.path === pathname ? current.notice : null;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useResultNotice(pathname: string): ResultNotice | null {
  return useSyncExternalStore(subscribe, () => resultNoticeOn(pathname), () => null);
}

/** Mounted once in the shell, which outlives the page: the notice ends when another path is shown. */
export function useResultNoticeLifetime(pathname: string) {
  useEffect(() => {
    if (current && current.path !== pathname) clearResult();
  }, [pathname]);
  useEffect(() => {
    // A page the browser keeps and restores must not show it again.
    window.addEventListener("pagehide", clearResult);
    return () => {
      window.removeEventListener("pagehide", clearResult);
      // The sign-in page has no shell: Back from it must not show the notice again.
      clearResult();
    };
  }, []);
}

const ROLES: readonly unknown[] = ["viewer", "editor", "admin"] satisfies Role[];
const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");

/**
 * The notice for an answer, or null. `given` is what only the form knows. A redirect without
 * `ok: true` is no success: an ended session and a missing second factor are answered that way too.
 */
export function noticeFor(actionId: string, result: unknown, given?: ResultNotice | null): ResultNotice | null {
  if (!isRecord(result) || result.ok !== true) return null;
  if (given) return given;
  if (actionId !== "admin.pending.approve" && actionId !== "admin.pending.reject") return null;
  if (result.outcome === "unchanged") return { kind: "user-already-handled" };
  // Any other outcome (a field this web does not know) stays silent.
  if (!isRecord(result.user)) return null;
  // A person without a name and address is called 「(이름 없음)」, as in the list of the queue.
  const name = userName({ displayName: text(result.user.displayName), email: text(result.user.email) });
  if (result.outcome === "approved" && ROLES.includes(result.role))
    return { kind: "user-approved", name, role: result.role as Role };
  return result.outcome === "rejected" ? { kind: "user-rejected", name } : null;
}
