import { afterEach, beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ effect: undefined as undefined | (() => void | (() => void)), pathname: "/stream", replace: vi.fn() }));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useEffect: (effect: () => void | (() => void)) => { mocks.effect = effect; },
}));
vi.mock("next/navigation", () => ({ usePathname: () => mocks.pathname, useRouter: () => ({ replace: mocks.replace }) }));
import { SessionActivity } from "./session-activity";
let target: EventTarget;
const key = "nwui-return-screen";
let storage: Map<string, string>;
let location: { pathname: string; search: string };
let fakeDocument: { visibilityState: string };
let cleanup: undefined | (() => void);
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-09-22T00:00:00Z"));
  vi.clearAllMocks();
  mocks.pathname = "/stream";
  location = { pathname: mocks.pathname, search: "" };
  storage = new Map();
  target = Object.assign(new EventTarget(), {
    location,
    sessionStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
    },
  });
  vi.stubGlobal("window", target);
  fakeDocument = { visibilityState: "visible" };
  vi.stubGlobal("document", fakeDocument);
});
afterEach(() => { cleanup?.(); cleanup = undefined; vi.unstubAllGlobals(); vi.useRealTimers(); });
const flush = async () => { await Promise.resolve(); await Promise.resolve(); };
it("renews on activity, throttles requests and never renews an idle tab", async () => {
  const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", fetch);
  SessionActivity({ gate: false }); cleanup = mocks.effect!() || undefined;
  await flush();
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(storage.get(key)).toBe(JSON.stringify({ screen: "/stream" }));
  location.search = "?range=1h";
  target.dispatchEvent(new Event("pointerdown"));
  expect(storage.get(key)).toBe(JSON.stringify({ screen: "/stream?range=1h" }));
  expect(fetch).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(8 * 60 * 60 * 1000);
  expect(fetch).toHaveBeenCalledTimes(1);
  target.dispatchEvent(new Event("keydown")); await flush();
  expect(fetch).toHaveBeenCalledTimes(2);
  cleanup?.(); cleanup = undefined;
  await vi.advanceTimersByTimeAsync(60_001);
  target.dispatchEvent(new Event("focus"));
  expect(fetch).toHaveBeenCalledTimes(2);
});
it("redirects a revoked session and sends cookies only to the same origin", async () => {
  const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 401 }));
  vi.stubGlobal("fetch", fetch);
  SessionActivity({ gate: false }); cleanup = mocks.effect!() || undefined; await flush();
  expect(mocks.replace).toHaveBeenCalledWith("/login");
  expect(fetch).toHaveBeenCalledWith("/api/ui/v1/session/refresh", expect.objectContaining({ method: "POST", credentials: "same-origin", redirect: "error" }));
});
it("does not renew hidden tabs or overlap an unresolved request", async () => {
  const fetch = vi.fn().mockImplementation(() => new Promise(() => {}));
  vi.stubGlobal("fetch", fetch);
  fakeDocument.visibilityState = "hidden";
  SessionActivity({ gate: false }); cleanup = mocks.effect!() || undefined;
  expect(fetch).not.toHaveBeenCalled();
  fakeDocument.visibilityState = "visible";
  target.dispatchEvent(new Event("focus"));
  await vi.advanceTimersByTimeAsync(60_001);
  target.dispatchEvent(new Event("pointerdown"));
  expect(fetch).toHaveBeenCalledTimes(1);
});


it("keeps the previous screen while the account gate is required", () => {
  location.pathname = mocks.pathname = "/account/2fa";
  const stored = JSON.stringify({ screen: "/stream", ended: true });
  storage.set(key, stored);
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 204 })));
  SessionActivity({ gate: true });
  cleanup = mocks.effect!() || undefined;
  expect(storage.get(key)).toBe(stored);
});

it("returns from the overview once after an external sign-in", () => {
  location.pathname = mocks.pathname = "/";
  storage.set(key, JSON.stringify({ screen: "/stream?range=1h", ended: true }));
  const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", fetch);

  SessionActivity({ gate: false });
  cleanup = mocks.effect!() || undefined;
  expect(mocks.replace).toHaveBeenCalledExactlyOnceWith("/stream?range=1h");
  expect(fetch).not.toHaveBeenCalled();

  // A forbidden destination can leave the overview mounted at the same pathname.
  target.dispatchEvent(new Event("focus"));
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(mocks.replace).toHaveBeenCalledTimes(1);
});

it("renews the session when an external sign-in restores a query on the overview", async () => {
  location.pathname = mocks.pathname = "/";
  storage.set(key, JSON.stringify({ screen: "/?x=1", ended: true }));
  const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", fetch);

  SessionActivity({ gate: false });
  cleanup = mocks.effect!() || undefined;
  expect(mocks.replace).toHaveBeenCalledExactlyOnceWith("/?x=1");
  expect(fetch).not.toHaveBeenCalled();

  await vi.advanceTimersByTimeAsync(60_001);
  target.dispatchEvent(new Event("focus"));
  expect(fetch).toHaveBeenCalledTimes(1);
});
