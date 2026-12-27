import { afterEach, beforeEach, expect, it, vi } from "vitest";

const store = vi.hoisted(() => ({ subscribe: undefined as undefined | ((notify: () => void) => () => void) }));
// The hook gives React a snapshot of the storage: it is read here as the browser reads it.
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useSyncExternalStore: <T,>(subscribe: (notify: () => void) => () => void, snapshot: () => T) => {
    store.subscribe = subscribe;
    return snapshot();
  },
}));

const KEY = "nwui-return-screen";
let location: { pathname: string; search: string; hash: string };
let values: Map<string, string>;
let returnScreen: typeof import("./return-screen");

beforeEach(async () => {
  vi.resetModules();
  values = new Map();
  location = { pathname: "/stream/new", search: "?filter=tcp", hash: "#ignored" };
  vi.stubGlobal("window", Object.assign(new EventTarget(), {
    location,
    sessionStorage: {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
    },
  }));
  returnScreen = await import("./return-screen");
});

afterEach(() => vi.unstubAllGlobals());

it("keeps the local path and query and only returns once after sign-in", () => {
  returnScreen.rememberScreen();
  expect(returnScreen.takeReturnScreen()).toBeNull();
  returnScreen.markEnded();
  expect(returnScreen.takeReturnScreen()).toBe("/stream/new?filter=tcp");
  expect(returnScreen.takeReturnScreen()).toBeNull();
  expect(returnScreen.takeReturnScreen(true)).toBe("/stream/new?filter=tcp");

  returnScreen.rememberScreen();
  expect(returnScreen.takeReturnScreen(true)).toBeNull();
});

it.each(["/audit?q=a%20b", "/audit?q=%5C", "/audit?q=100%"])(
  "remembers the original search in %s",
  (screen) => {
    location.pathname = "/audit";
    location.search = screen.slice("/audit".length);
    returnScreen.rememberScreen();
    returnScreen.markEnded();
    expect(returnScreen.takeReturnScreen()).toBe(screen);
  },
);

it("discards the previous screen when an authenticated path cannot be remembered", () => {
  returnScreen.rememberScreen();
  location.pathname = "/broken%path";
  returnScreen.rememberScreen();
  expect(values.has(KEY)).toBe(false);
});

it.each(["//external.test", "/\\external.test", "/%2f%2fexternal.test", "/login?x", "/login/2fa", "/setup", "/api/x", "/a/../login", "/%6cogin"])(
  "rejects the stored destination %s",
  (screen) => {
    values.set(KEY, JSON.stringify({ screen, ended: true }));
    expect(returnScreen.takeReturnScreen()).toBeNull();
  },
);

it("keeps the old behaviour when storage is broken or inaccessible", () => {
  values.set(KEY, "{invalid");
  returnScreen.markEnded();
  expect(returnScreen.takeReturnScreen()).toBeNull();

  Object.defineProperty(window, "sessionStorage", {
    get() { throw new Error("storage denied"); },
  });
  expect(() => returnScreen.rememberScreen()).not.toThrow();
  expect(() => returnScreen.markEnded()).not.toThrow();
  expect(returnScreen.takeReturnScreen()).toBeNull();
});

it("keeps the remembered screen during a gate and stops writing after deliberate sign-out", () => {
  returnScreen.rememberScreen();
  returnScreen.markEnded();
  returnScreen.setReturnScreenGate(true);
  returnScreen.rememberScreen();
  expect(returnScreen.takeReturnScreen()).toBe("/stream/new?filter=tcp");

  returnScreen.setReturnScreenGate(false);
  returnScreen.forgetScreen();
  returnScreen.rememberScreen();
  expect(values.has(KEY)).toBe(false);
});

it("re-arms the tried screen when a session expires during mandatory enrollment", () => {
  returnScreen.rememberScreen();
  returnScreen.markEnded();
  expect(returnScreen.takeReturnScreen()).toBe("/stream/new?filter=tcp");

  returnScreen.setReturnScreenGate(true);
  location.pathname = "/account/2fa";
  returnScreen.rememberScreen();
  returnScreen.markEnded();

  expect(returnScreen.takeReturnScreen()).toBe("/stream/new?filter=tcp");
  expect(returnScreen.takeReturnScreen()).toBeNull();
});

it("removes a stale destination if a new write exceeds the quota and retries on next activity", () => {
  returnScreen.rememberScreen();
  vi.spyOn(window.sessionStorage, "setItem").mockImplementationOnce(() => {
    throw new DOMException("storage quota exceeded", "QuotaExceededError");
  });
  location.pathname = "/audit";
  location.search = "";
  returnScreen.rememberScreen();
  expect(values.has(KEY)).toBe(false);

  returnScreen.rememberScreen();
  returnScreen.markEnded();
  expect(returnScreen.takeReturnScreen()).toBe("/audit");
});

it("keeps the policy note through later activity and returns after a new document loads", async () => {
  returnScreen.rememberScreen();
  returnScreen.noteDone("policySaved");
  returnScreen.rememberScreen();
  returnScreen.markEnded();
  expect(returnScreen.takeReturnScreen()).toBeNull();
  expect(JSON.parse(values.get(KEY) ?? "null")).toEqual({
    screen: "/stream/new?filter=tcp",
    ended: true,
    policySaved: true,
  });

  vi.resetModules();
  const newDocument = await import("./return-screen");
  expect(newDocument.takeReturnScreen()).toBe("/stream/new?filter=tcp");
  expect(JSON.parse(values.get(KEY) ?? "null")).toEqual({
    screen: "/stream/new?filter=tcp",
    tried: true,
  });
});

it.each([
  ["providerOff", "/admin/oauth/kc/edit"],
  ["providerGone", "/admin/oauth"],
] as const)("keeps a screen that still exists after %s", async (kind, kept) => {
  location.pathname = "/admin/oauth/kc/edit";
  location.search = "";
  returnScreen.rememberScreen();
  returnScreen.noteDone(kind);
  returnScreen.rememberScreen();
  expect(JSON.parse(values.get(KEY) ?? "null")).toEqual({ screen: kept, ended: true, [kind]: true });

  vi.resetModules();
  const newDocument = await import("./return-screen");
  expect(newDocument.takeReturnScreen()).toBe(kept);
  // The note is said once: after the sign-in only the screen is left.
  expect(JSON.parse(values.get(KEY) ?? "null")).toEqual({ screen: kept, tried: true });
});

it.each([
  ["nothing", null, null],
  ["a screen of an open session", '{"screen":"/audit"}', null],
  ["an ended session", '{"screen":"/audit","ended":true}', "ended"],
  ["a saved policy, also as the version before stored it", '{"screen":"/audit","ended":true,"policySaved":true}', "policy"],
  ["a stopped provider", '{"screen":"/audit","ended":true,"providerOff":true}', "providerOff"],
  ["a deleted provider", '{"screen":"/admin/oauth","ended":true,"providerGone":true}', "providerGone"],
  ["a screen already returned to", '{"screen":"/audit","tried":true}', null],
  ["a name this version does not know", '{"screen":"/audit","ended":true,"later":true}', "ended"],
  ["another value than true", '{"screen":"/audit","ended":true,"providerOff":"yes"}', null],
  ["ended and tried together", '{"screen":"/audit","ended":true,"tried":true}', null],
  ["a kind without a screen", '{"ended":true,"providerGone":true}', null],
  ["a screen that is never returned to", '{"screen":"/login","ended":true,"policySaved":true}', null],
  ["broken text", '{"screen":"/audit","ended":tr', null],
])("reads the notice of the sign-in page from what is stored: %s", (_, stored, notice) => {
  if (stored !== null) values.set(KEY, stored);
  expect(returnScreen.useSignInNotice()).toBe(notice);
});

it("tells the sign-in page when the stored value changes", () => {
  returnScreen.rememberScreen();
  expect(returnScreen.useSignInNotice()).toBeNull();
  const notify = vi.fn();
  const stop = store.subscribe!(notify);
  returnScreen.markEnded();
  expect(notify).toHaveBeenCalledOnce();
  expect(returnScreen.useSignInNotice()).toBe("ended");
  stop();
  returnScreen.takeReturnScreen();
  expect(notify).toHaveBeenCalledOnce();
});
