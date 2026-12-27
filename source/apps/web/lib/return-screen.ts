"use client";

import { useSyncExternalStore } from "react";

const KEY = "nwui-return-screen";
const CHANGE = "nwui-return-screen-change";
/** What the person did that ended the own session as well. The sign-in page says it. */
const DONE = ["policySaved", "providerOff", "providerGone"] as const;
type Done = (typeof DONE)[number];
type SavedScreen = { screen: string; ended?: true; tried?: true } & Partial<Record<Done, true>>;
let paused = false;
let gate = false;

/** Navigation commands must stay on this UI origin, including after decoding. */
export function safeLocalRedirect(target: string): string | null {
  try {
    const decoded = decodeURIComponent(target);
    if (!target.startsWith("/") || decoded.startsWith("//") || decoded.includes("\\")
      || [...decoded].some((char) => char.charCodeAt(0) <= 32 || char.charCodeAt(0) === 127)) return null;
    const url = new URL(target, "https://ui.invalid");
    return url.origin === "https://ui.invalid" ? target : null;
  } catch { return null; }
}

const EXCLUDED_PATH = /^\/(login|setup|api)(\/|$)/;

function allowedScreen(screen: string) {
  try {
    const url = new URL(screen, "https://ui.invalid");
    return url.origin === "https://ui.invalid"
      && screen === url.pathname + url.search
      && !!safeLocalRedirect(url.pathname)
      && !EXCLUDED_PATH.test(decodeURIComponent(url.pathname));
  } catch { return false; }
}

function read(): SavedScreen | null {
  try {
    const saved = JSON.parse(window.sessionStorage.getItem(KEY) ?? "null") as SavedScreen | null;
    if (!saved || typeof saved.screen !== "string" || !allowedScreen(saved.screen)
      || (saved.ended !== undefined && saved.ended !== true)
      || (saved.tried !== undefined && saved.tried !== true)
      || DONE.some((kind) => saved[kind] !== undefined && saved[kind] !== true)
      || (saved.ended && saved.tried)) return null;
    return saved;
  } catch { return null; }
}

function write(value: SavedScreen | null): boolean {
  try {
    if (value) window.sessionStorage.setItem(KEY, JSON.stringify(value));
    else window.sessionStorage.removeItem(KEY);
    window.dispatchEvent(new Event(CHANGE));
    return true;
  } catch {
    if (value) {
      try {
        window.sessionStorage.removeItem(KEY);
        window.dispatchEvent(new Event(CHANGE));
      } catch { /* Clearing stale storage is best effort. */ }
    }
    return false;
  }
}

// The mounted shell knows when an account screen is a mandatory gate.
export function setReturnScreenGate(required: boolean) {
  gate = required;
}

export function rememberScreen() {
  if (paused || gate) return;
  try {
    const { pathname, search } = window.location;
    // Public entry points are never the screen being resumed, including on a sign-in 401.
    if (EXCLUDED_PATH.test(pathname)) return;
    const screen = pathname + search;
    write(allowedScreen(screen) ? { screen } : null);
  } catch { /* A missing browser or storage must not change navigation. */ }
}

export function forgetScreen() {
  paused = true;
  write(null);
}

export function noteDone(kind: Done) {
  if (paused) return;
  const saved = read();
  paused = true;
  // The page of a deleted provider is gone: its list is the screen to come back to.
  if (saved) write({ screen: kind === "providerGone" ? "/admin/oauth" : saved.screen, ended: true, [kind]: true });
}

export function markEnded() {
  if (paused) return;
  const saved = read();
  if (saved && !saved.ended) write({ ...saved, ended: true, tried: undefined });
}

export function takeReturnScreen(includeTried = false): string | null {
  if (paused) return null;
  const saved = read();
  if (!saved || !(saved.ended || (includeTried && saved.tried))) return null;
  return write({ screen: saved.screen, tried: true }) ? saved.screen : null;
}

function subscribe(notify: () => void) {
  window.addEventListener(CHANGE, notify);
  return () => window.removeEventListener(CHANGE, notify);
}

export function useSignInNotice() {
  return useSyncExternalStore(subscribe, () => {
    const saved = read();
    if (saved?.policySaved) return "policy";
    if (saved?.providerOff) return "providerOff";
    if (saved?.providerGone) return "providerGone";
    return saved?.ended ? "ended" : null;
  }, () => null);
}
