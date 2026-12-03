import { afterEach, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { Table, Td, Tr } from "@repo/ui";

const hooks = vi.hoisted(() => ({
  node: { scrollWidth: 600, clientWidth: 600, firstElementChild: {} },
  overflow: false,
  effects: [] as (() => unknown)[],
  observed: [] as unknown[],
}));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useRef: () => ({ current: hooks.node }),
  useState: (initial: unknown) => typeof initial === "boolean"
    ? [hooks.overflow, (next: boolean) => { hooks.overflow = next; }]
    : [initial, () => {}],
  useEffect: (effect: () => unknown) => hooks.effects.push(effect),
}));
afterEach(() => vi.unstubAllGlobals());

it("makes the table's scroll region a tab stop only while the table overflows", () => {
  let resize: () => void = () => {};
  vi.stubGlobal("ResizeObserver", class {
    constructor(measure: () => void) { resize = measure; }
    observe(target: unknown) { hooks.observed.push(target); }
    disconnect() {}
  });
  const table = (
    <Table label="감사 로그">
      <tbody><Tr><Td>row</Td></Tr></tbody>
    </Table>
  );
  const region = () => renderToStaticMarkup(table).match(/<div[^>]*role="region"[^>]*>/)?.[0] ?? "";
  expect(region()).toContain('aria-label="감사 로그"');
  expect(region()).not.toContain("tabindex");
  const cleanup = hooks.effects[0]!() as () => void;
  // The table itself is watched too: a wider table changes overflow without resizing the region.
  expect(hooks.observed).toEqual([hooks.node, hooks.node.firstElementChild]);
  expect(region()).not.toContain("tabindex");
  hooks.node.scrollWidth = 640;
  resize();
  expect(region()).toContain('tabindex="0"');
  hooks.node.scrollWidth = 600;
  resize();
  expect(region()).not.toContain("tabindex");
  cleanup();
});
