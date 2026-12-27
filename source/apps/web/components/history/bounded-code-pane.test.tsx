import { afterEach, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { Banner, CodePane } from "@repo/ui";

const hooks = vi.hoisted(() => ({
  node: { scrollWidth: 120, clientWidth: 120, scrollHeight: 500, clientHeight: 500 },
  overflow: false,
  effects: [] as (() => unknown)[],
}));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useRef: () => ({ current: hooks.node }),
  useState: (initial: unknown) => typeof initial === "boolean"
    ? [hooks.overflow, (next: boolean) => { hooks.overflow = next; }]
    : [initial, () => {}],
  useEffect: (effect: () => unknown) => hooks.effects.push(effect),
}));
afterEach(() => {
  hooks.effects.length = 0;
  hooks.overflow = false;
  vi.unstubAllGlobals();
});

it("sets the bounded code body's tab index only when it overflows", () => {
  let resize: () => void = () => {};
  vi.stubGlobal("ResizeObserver", class {
    constructor(measure: () => void) { resize = measure; }
    observe() {}
    disconnect() {}
  });
  const code = <CodePane title="servers" code="[]" copyLabel={false} bounded />;
  renderToStaticMarkup(code);
  const cleanup = hooks.effects[0]!() as () => void;
  const html = renderToStaticMarkup(code);
  const titleId = html.match(/<h2[^>]*id="([^"]+)"[^>]*>servers<\/h2>/)?.[1];
  expect(titleId).toBeTruthy();
  expect(html).toContain(`data-bounded="" role="region" aria-labelledby="${titleId}"`);
  expect(renderToStaticMarkup(code)).not.toContain('tabindex="0"');
  hooks.node.scrollHeight = 520;
  resize();
  expect(renderToStaticMarkup(code)).toMatch(/<pre[^>]*data-bounded=""[^>]*tabindex="0"/);
  hooks.node.scrollHeight = 500;
  resize();
  expect(renderToStaticMarkup(code)).not.toContain('tabindex="0"');
  cleanup();
});

it("makes a Banner's raw output a tab stop only while it overflows", () => {
  let resize: () => void = () => {};
  vi.stubGlobal("ResizeObserver", class {
    constructor(measure: () => void) { resize = measure; }
    observe() {}
    disconnect() {}
  });
  const banner = <Banner tone="error" title="검사 실패" output={"line 1\nline 2"} />;
  const pane = () => renderToStaticMarkup(banner).match(/<pre[^>]*>/)?.[0] ?? "";
  expect(pane()).toContain("bannerOutput");
  expect(pane()).not.toContain("tabindex");
  const cleanup = hooks.effects[0]!() as () => void;
  expect(pane()).not.toContain("tabindex");
  hooks.node.scrollHeight = 520;
  resize();
  expect(pane()).toContain('tabindex="0"');
  hooks.node.scrollHeight = 500;
  resize();
  expect(pane()).not.toContain("tabindex");
  cleanup();
});
