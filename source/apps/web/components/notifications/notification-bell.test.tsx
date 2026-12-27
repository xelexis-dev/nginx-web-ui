import type { Role } from "@repo/contracts";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ShellRole } from "../operations/shell-role";
import { NotificationBell } from "./notification-bell";
import type { ToastInput } from "./toast-provider";

const hooks = vi.hoisted(() => ({
  states: [] as unknown[],
  cursor: 0,
  effects: [] as (() => unknown)[],
  deps: [] as (readonly unknown[] | undefined)[],
  committed: undefined as readonly unknown[] | undefined,
  callbacks: [] as { callback: unknown; deps: readonly unknown[] }[],
  callbackCursor: 0,
  poll: () => {},
  toast: vi.fn(),
}));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useState: (initial: unknown) => {
    // The panel is drawn open.
    if (initial === false) return [true, () => {}];
    const index = hooks.cursor++;
    return [
      index in hooks.states ? hooks.states[index] : initial,
      (next: unknown) => { hooks.states[index] = next; },
    ];
  },
  useRef: (current: unknown) => ({ current }),
  useEffect: (effect: () => unknown, deps?: readonly unknown[]) => { hooks.effects.push(effect); hooks.deps.push(deps); },
  useCallback: (callback: unknown, deps: readonly unknown[]) => {
    const index = hooks.callbackCursor++;
    const last = hooks.callbacks[index];
    if (last && deps.every((dep, at) => Object.is(dep, last.deps[at]))) return last.callback;
    hooks.callbacks[index] = { callback, deps };
    return callback;
  },
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {} }) }));
vi.mock("./toast-provider", () => ({ useToast: () => ({ toast: hooks.toast }) }));
vi.mock("@/components/time/time", () => ({ Time: () => null }));
vi.mock("@/lib/visible-interval", () => ({
  startVisibleInterval: (run: () => void) => { hooks.poll = run; return () => {}; },
}));

beforeEach(() => {
  hooks.states = [];
  hooks.callbacks = [];
  hooks.committed = undefined;
  hooks.toast.mockClear();
});
afterEach(() => vi.unstubAllGlobals());

function draw(role: Role | null) {
  hooks.cursor = 0;
  hooks.callbackCursor = 0;
  hooks.effects = [];
  hooks.deps = [];
  return renderToStaticMarkup(<ShellRole.Provider value={role}><NotificationBell /></ShellRole.Provider>);
}

it.each([
  ["admin", true],
  ["editor", false],
  ["viewer", false],
  // Outside a shell: the API decides.
  [null, true],
] as const)("offers 「백업 목록」 only to a role that may open it: %s", async (role, offered) => {
  const item = { type: "backup", severity: "error", body: null, createdAt: "2026-12-24T00:00:00Z" };
  let items: object[] = [];
  vi.stubGlobal("fetch", async () => ({ ok: true, json: async () => ({ items, unreadCount: items.length }) }));
  draw(role);
  hooks.effects[0]!();
  // The first answer is the base line, without a toast.
  await vi.waitFor(() => expect(hooks.states[1]).toBe(0));

  items = [
    { ...item, id: "backup", title: "백업 실패", link: "/admin/backups" },
    { ...item, id: "certificate", title: "갱신 실패", link: "/certificates/c1" },
  ];
  hooks.poll();
  await vi.waitFor(() => expect(hooks.toast).toHaveBeenCalledTimes(2));
  expect(hooks.toast.mock.calls.map(([toast]: ToastInput[]) => [toast!.title, toast!.link, toast!.linkLabel])).toEqual([
    ["갱신 실패", "/certificates/c1", "인증서 상세"],
    ["백업 실패", offered ? "/admin/backups" : null, offered ? "백업 목록" : undefined],
  ]);

  const panel = draw(role);
  expect(panel).toContain("백업 실패");
  expect(panel).toContain('href="/certificates/c1"');
  expect(panel.includes('href="/admin/backups"')).toBe(offered);
});

/** Runs the effect of the bell as React does: again only when something it depends on has changed. */
function commit() {
  const deps = hooks.deps[0];
  if (deps && hooks.committed?.every((dep, index) => Object.is(dep, deps[index]))) return;
  hooks.committed = deps;
  hooks.effects[0]!();
}

it("loads again when the role changes while the panel is open", async () => {
  const items = [{
    id: "backup", type: "backup", severity: "error", title: "백업 실패", body: null, link: "/admin/backups",
    createdAt: "2026-12-24T00:00:00Z",
  }];
  const load = vi.fn(async () => ({ ok: true, json: async () => ({ items, unreadCount: 1 }) }));
  vi.stubGlobal("fetch", load);
  draw("admin");
  commit();
  await vi.waitFor(() => expect(hooks.states[1]).toBe(1));

  // Control: the same role again loads nothing.
  expect(draw("admin")).toContain('href="/admin/backups"');
  commit();
  expect(load).toHaveBeenCalledTimes(1);

  draw("editor");
  commit();
  expect(load).toHaveBeenCalledTimes(2);
  await vi.waitFor(() => expect(hooks.states[0]).toEqual([{ ...items[0], link: null }]));
  const panel = draw("editor");
  expect(panel).toContain("백업 실패");
  expect(panel).not.toContain('href="/admin/backups"');
});
