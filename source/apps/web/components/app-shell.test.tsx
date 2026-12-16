import { afterEach, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { AppShell } from "@repo/ui";

const hooks = vi.hoisted(() => ({
  refs: [] as { current: unknown }[],
  effects: [] as (() => unknown)[],
}));

vi.mock("react", async (original) => {
  const react = await original<typeof import("react")>();
  return {
    ...react,
    useRef: (initial: unknown) => hooks.refs.shift() ?? react.useRef(initial),
    useState: (initial: unknown) => [initial, () => {}],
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
