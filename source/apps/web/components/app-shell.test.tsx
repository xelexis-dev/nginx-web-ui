import { afterEach, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { AppShell } from "@repo/ui";
import { onRouterTransitionStart } from "../instrumentation-client";
import { subscribeToNavigationStart } from "@/lib/navigation-progress";

const hooks = vi.hoisted(() => ({
  refs: [] as { current: unknown }[],
  effects: [] as (() => unknown)[],
  // AppShell's own states in their order: open, collapsed, narrow, mid, overlay.
  states: [] as boolean[],
}));

vi.mock("react", async (original) => {
  const react = await original<typeof import("react")>();
  return {
    ...react,
    useRef: (initial: unknown) => hooks.refs.shift() ?? react.useRef(initial),
    useState: (initial: unknown) => [hooks.states.shift() ?? initial, () => {}],
    useEffect: (effect: () => unknown) => hooks.effects.push(effect),
  };
});

afterEach(() => vi.unstubAllGlobals());

it.each([
  { overlay: "open", focusOn: "body", movesFocus: true },
  { overlay: "open", focusOn: "page", movesFocus: false },
  { overlay: "closed", focusOn: "body", movesFocus: false },
])("handles MID to NARROW with overlay $overlay and focus on $focusOn", ({
  overlay,
  focusOn,
  movesFocus,
}) => {
  const body = {};
  const pageControl = {};
  const menuToggle = {};
  const initialFocus = focusOn === "body" ? body : pageControl;
  const document = {
    body,
    activeElement: initialFocus,
    documentElement: { dataset: { navCollapsed: "false" } },
  };
  hooks.refs = [
    { current: null },
    { current: { focus: () => { document.activeElement = menuToggle; } } },
    { current: { contains: () => false } },
    { current: null },
    { current: { dataset: { navOverlay: overlay } } },
  ];
  hooks.effects = [];

  const mid = { matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() };
  const narrow = { matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() };
  vi.stubGlobal("document", document);
  vi.stubGlobal("window", {
    matchMedia: (query: string) => {
      if (query === "(min-width: 769px) and (max-width: 1279px)") return mid;
      expect(query).toBe("(max-width: 768px)");
      return narrow;
    },
  });

  const html = renderToStaticMarkup(
    <AppShell currentPath="/" nav={[]}>
      <button type="button">본문 동작</button>
    </AppShell>,
  );
  expect(html).toMatch(/<button[^>]+aria-label="메뉴 열기"/);
  for (const effect of hooks.effects) effect();

  const [event, onMidChange] = mid.addEventListener.mock.calls[0]!;
  expect(event).toBe("change");
  mid.matches = false;
  narrow.matches = true;
  onMidChange();

  expect(document.activeElement).toBe(movesFocus ? menuToggle : initialFocus);
});

it.each(["/admin", "/"])("renders the leading item without a current marker at %s", (currentPath) => {
  const html = renderToStaticMarkup(
    <AppShell currentPath={currentPath} navLead={{ href: "/", label: "관리자 패널 나가기", icon: "arrowLeft" }}
      nav={[{ id: "admin", label: "관리자", items: [{ href: currentPath, label: "현재 화면", match: "exact" }] }]}>
      <p>본문</p>
    </AppShell>,
  );
  const sidebar = html.slice(html.indexOf("<aside"), html.indexOf("</aside>"));
  const links = sidebar.match(/<a [^>]+>/g);
  expect(links).toHaveLength(2);
  expect(links?.[0]).toContain('href="/"');
  expect(links?.[0]).not.toContain("title=");
  expect(sidebar).toContain(">관리자 패널 나가기</span>");
  expect(links?.[0]).not.toContain("aria-current");
  expect(links?.[1]).toContain('aria-current="page"');
});

function sidebarOf(states: { open?: boolean; collapsed?: boolean; narrow?: boolean; mid?: boolean; overlay?: boolean }) {
  hooks.states = [states.open, states.collapsed, states.narrow, states.mid, states.overlay].map(Boolean);
  const html = renderToStaticMarkup(
    <AppShell currentPath="/" nav={[{ id: "ops", label: "운영", items: [{ href: "/logs", label: "로그" }] }]}>
      <p>본문</p>
    </AppShell>,
  );
  return html.slice(html.indexOf("<aside"), html.indexOf("</aside>"));
}

it("names the menu once, and the drawer as a dialog", () => {
  const named = 'aria-label="주요 내비게이션"';
  const menu = sidebarOf({});
  expect(menu.match(/<aside[^>]*>/)?.[0]).not.toContain("aria-label");
  expect(menu.split(named)).toHaveLength(2);
  expect(menu.match(/<nav[^>]*>/)?.[0]).toContain(named);
  const drawer = sidebarOf({ open: true, narrow: true }).match(/<aside[^>]*>/)?.[0];
  expect(drawer).toContain('role="dialog"');
  expect(drawer).toContain(named);
});

it.each([
  ["expanded", {}, false],
  ["collapsed", { collapsed: true }, true],
  ["rail at 769 to 1279", { mid: true }, true],
  ["opened over the page at 769 to 1279", { mid: true, overlay: true }, false],
  ["drawer after a collapsed wide menu", { open: true, narrow: true, collapsed: true }, false],
] as const)("names an item in a tooltip only while its word is hidden: %s", (_name, states, titled) => {
  const link = sidebarOf(states).match(/<a [^>]*href="\/logs"[^>]*>/)?.[0] ?? "";
  expect(link).not.toBe("");
  expect(link.includes('title="로그"')).toBe(titled);
});

it("shows the indeterminate progress line only while navigation is pending", () => {
  const render = (navigationBusy: boolean) =>
    renderToStaticMarkup(
      <AppShell currentPath="/" nav={[]} navigationBusy={navigationBusy}>
        <p>본문</p>
      </AppShell>,
    );

  expect(render(false)).not.toContain('role="progressbar"');
  expect(render(true)).toContain('role="progressbar" aria-label="화면을 불러오는 중"');
  expect(render(true)).not.toContain("aria-valuenow");
});

it("notifies each mounted shell of navigation starts until it unsubscribes", () => {
  const first = vi.fn();
  const second = vi.fn();
  const unsubscribeFirst = subscribeToNavigationStart(first);
  const unsubscribeSecond = subscribeToNavigationStart(second);

  onRouterTransitionStart();
  unsubscribeFirst();
  onRouterTransitionStart();
  unsubscribeSecond();

  expect(first).toHaveBeenCalledTimes(1);
  expect(second).toHaveBeenCalledTimes(2);
});
