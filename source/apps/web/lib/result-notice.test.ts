import { afterEach, beforeEach, expect, it, vi } from "vitest";

const effects = vi.hoisted(() => [] as Array<() => void | (() => void)>);
vi.mock("react", async (original) => ({
  ...await original<typeof import("react")>(),
  useEffect: (effect: () => void | (() => void)) => { effects.push(effect); },
}));
import { announceResult, clearResult, noticeFor, resultNoticeOn, useResultNoticeLifetime } from "./result-notice";

const converted = { kind: "server-converted", unchanged: true } as const;
/** Runs the effects of one shell render; the returned function is the unmount. */
function showPath(pathname: string) {
  effects.length = 0;
  useResultNoticeLifetime(pathname);
  const cleanups = effects.map((effect) => effect());
  return () => cleanups.forEach((cleanup) => cleanup?.());
}
let storage: ReturnType<typeof vi.fn>;
beforeEach(() => {
  clearResult();
  storage = vi.fn();
  vi.stubGlobal("window", Object.assign(new EventTarget(), {
    sessionStorage: { setItem: storage }, localStorage: { setItem: storage },
    history: { pushState: storage, replaceState: storage },
  }));
});
afterEach(() => vi.unstubAllGlobals());

it("shows a result only on the path it was announced for, and keeps it out of storage and the address", () => {
  announceResult("/reverse-proxy/s1?from=edit#top", converted);
  expect(resultNoticeOn("/reverse-proxy/s1")).toBe(converted);
  expect(resultNoticeOn("/reverse-proxy/s1/edit")).toBeNull();
  expect(resultNoticeOn("/reverse-proxy/s2")).toBeNull();
  expect(storage).not.toHaveBeenCalled();
});

it.each([
  ["/nodes/n/reverse-proxy/a%2Fb", "/nodes/n/reverse-proxy/a%2Fb"],
  ["/reverse-proxy/서버 1", "/reverse-proxy/%EC%84%9C%EB%B2%84%201"],
])("matches the pathname the router reports for %s", (target, pathname) => {
  announceResult(target, converted);
  expect(resultNoticeOn(pathname)).toBe(converted);
});

it("lives until another path is shown, and does not come back with it", () => {
  // The form page is still shown when the result is announced.
  showPath("/reverse-proxy/s1/edit");
  announceResult("/reverse-proxy/s1", converted);
  showPath("/reverse-proxy/s1");
  expect(resultNoticeOn("/reverse-proxy/s1")).toBe(converted);
  showPath("/reverse-proxy");
  showPath("/reverse-proxy/s1");
  expect(resultNoticeOn("/reverse-proxy/s1")).toBeNull();
});

it("is gone from a page the browser keeps and restores, and stops listening with the shell", () => {
  const leave = showPath("/reverse-proxy/s1");
  announceResult("/reverse-proxy/s1", converted);
  window.dispatchEvent(new Event("pagehide"));
  expect(resultNoticeOn("/reverse-proxy/s1")).toBeNull();
  leave();
  announceResult("/reverse-proxy/s1", converted);
  window.dispatchEvent(new Event("pagehide"));
  expect(resultNoticeOn("/reverse-proxy/s1")).toBe(converted);
});

it("ends with the shell, so Back from the sign-in page does not show it again", () => {
  const leave = showPath("/admin/pending");
  announceResult("/admin/pending", converted);
  leave();
  showPath("/admin/pending");
  expect(resultNoticeOn("/admin/pending")).toBeNull();
});

const user = { email: "lee@example.test", displayName: "이현우" };
it("names the person and the stored role as the API reports them", () => {
  expect(noticeFor("admin.pending.approve", { ok: true, outcome: "approved", role: "editor", user }))
    .toEqual({ kind: "user-approved", name: "이현우", role: "editor" });
  expect(noticeFor("admin.pending.reject", { ok: true, outcome: "rejected", user }))
    .toEqual({ kind: "user-rejected", name: "이현우" });
  expect(noticeFor("admin.pending.reject", { ok: true, outcome: "rejected", user: { ...user, displayName: null } }))
    .toEqual({ kind: "user-rejected", name: "lee@example.test" });
});

it.each([
  { email: null, displayName: null },
  { email: "", displayName: " " },
])("tells the result also for a person without a name and address: %j", (nameless) => {
  expect(noticeFor("admin.pending.approve", { ok: true, outcome: "approved", role: "editor", user: nameless }))
    .toEqual({ kind: "user-approved", name: "(이름 없음)", role: "editor" });
  expect(noticeFor("admin.pending.reject", { ok: true, outcome: "rejected", user: nameless }))
    .toEqual({ kind: "user-rejected", name: "(이름 없음)" });
});

it("tells that somebody else was faster, for both commands and never as a success (M4-9)", () => {
  for (const id of ["admin.pending.approve", "admin.pending.reject"]) {
    expect(noticeFor(id, { ok: true, outcome: "unchanged" })).toEqual({ kind: "user-already-handled" });
    expect(noticeFor(id, { ok: false, outcome: "unchanged" })).toBeNull();
  }
  expect(noticeFor("admin.users.toggle", { ok: true, outcome: "unchanged" })).toBeNull();
});

it.each([
  ["an unknown outcome", { ok: true, outcome: "later", user }],
  ["an unknown role", { ok: true, outcome: "approved", role: "owner", user }],
  ["no role", { ok: true, outcome: "approved", user }],
  ["no person", { ok: true, outcome: "rejected" }],
  ["an older API", undefined],
  ["a refusal", { ok: false, outcome: "approved", role: "editor", user }],
])("claims no approval or rejection for %s", (_, result) => {
  expect(noticeFor("admin.pending.approve", result)).toBeNull();
  expect(noticeFor("admin.pending.reject", result)).toBeNull();
});

it("uses what the form knows only after a success, and reads people from the queue commands only", () => {
  expect(noticeFor("reverse-proxy.updateServer", { ok: true }, converted)).toBe(converted);
  for (const result of [undefined, null, { ok: false }, { ok: "true" }, []])
    expect(noticeFor("reverse-proxy.updateServer", result, converted)).toBeNull();
  expect(noticeFor("admin.users.toggle", { ok: true, outcome: "rejected", user })).toBeNull();
});
