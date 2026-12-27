import { afterEach, beforeEach, expect, it, vi } from "vitest";
const hooks = vi.hoisted(() => ({ effect: undefined as undefined | (() => void | (() => void)), left: 0 }));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useState: (initial: number) => {
    hooks.left = initial;
    return [initial, (value: number) => { hooks.left = value; }];
  },
  useEffect: (effect: () => void | (() => void)) => { hooks.effect = effect; },
}));
import { RETRY_KEY, RETRY_MEMORY_MS } from "@/lib/api-unavailable";
import { ApiUnavailableScreen } from "./api-unavailable-screen";

const reload = vi.fn();
let storage: Map<string, string>;
let leave: undefined | (() => void);
beforeEach(() => {
  vi.useFakeTimers();
  reload.mockClear();
  storage = new Map();
  vi.stubGlobal("window", { location: { reload } });
  vi.stubGlobal("sessionStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
  });
});
afterEach(() => {
  leave?.();
  leave = undefined;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
/** Opens the screen as one page load does. The tab keeps its storage, everything else starts anew. */
function open() {
  leave?.();
  ApiUnavailableScreen();
  leave = hooks.effect!() || undefined;
}
const note = () => JSON.parse(storage.get(RETRY_KEY) ?? "null") as { step: number; at: number } | null;

it("counts 5, 10, 20 and then always 30 seconds down to one reload each", () => {
  for (const [seconds, next] of [[5, 1], [10, 2], [20, 3], [30, 3], [30, 3]] as const) {
    reload.mockClear();
    open();
    expect(hooks.left).toBe(seconds);
    vi.advanceTimersByTime((seconds - 1) * 1000);
    expect(hooks.left).toBe(1);
    expect(reload).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1000);
    // Once: a second call would cut off the request that is under way.
    vi.advanceTimersByTime(5000);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(note()).toEqual({ step: next, at: Date.now() - 5000 });
  }
});

it("takes the wait that was stored, and the first one again for a note older than a minute", () => {
  storage.set(RETRY_KEY, JSON.stringify({ step: 2, at: Date.now() - RETRY_MEMORY_MS + 1 }));
  open();
  expect(hooks.left).toBe(20);
  // Opening the screen does not move it on, only its own reload does.
  expect(note()?.step).toBe(2);
  storage.set(RETRY_KEY, JSON.stringify({ step: 2, at: Date.now() - RETRY_MEMORY_MS }));
  open();
  expect(hooks.left).toBe(5);
});

it("stops counting when the screen goes away", () => {
  open();
  leave?.();
  vi.advanceTimersByTime(60_000);
  expect(reload).not.toHaveBeenCalled();
  expect(note()).toBeNull();
});
