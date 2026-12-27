import { beforeEach, describe, expect, it, vi } from "vitest";
import type { HTMLAttributes, ReactElement } from "react";
import { SectionNavScroll, revealLink } from "../../../packages/ui/src/section-nav-scroll";

const hooks = vi.hoisted(() => ({ effects: [] as (() => void | (() => void))[] }));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useRef: (initial: unknown) => ({ current: initial }),
  useEffect: (effect: () => void | (() => void)) => { hooks.effects.push(effect); },
}));

/** A strip 300 wide that starts at 16. Links are named by their left edge and width inside it. */
function strip(links: { left: number; width: number; active?: boolean }[]) {
  const nav = { scrollLeft: 0, focused: -1, visible: true };
  const boxes = links.map(({ left, width }, index) => ({
    matches: (selector: string) => selector === "a:focus-visible" && nav.focused === index && nav.visible,
    getBoundingClientRect: () => ({ left: 16 + left - nav.scrollLeft, right: 16 + left + width - nav.scrollLeft, width }),
  }));
  const element = Object.assign(nav, {
    getBoundingClientRect: () => ({ left: 16, right: 316, width: 300 }),
    querySelector: (selector: string) => selector === "a:focus-visible"
      ? (nav.visible ? boxes[nav.focused] : undefined) ?? null
      : boxes[links.findIndex((link) => link.active)] ?? null,
  });
  return { nav: element, boxes, reveal: () => revealLink(element as unknown as HTMLElement) };
}

const LINKS = [{ left: 0, width: 60, active: true }, { left: 84, width: 60 }, { left: 280, width: 60 }, { left: 364, width: 60 }];

describe("the link a tab strip shows", () => {
  it("is the active one until a link has the keyboard focus", () => {
    const { nav, reveal } = strip(LINKS);
    nav.scrollLeft = 40;
    reveal();
    expect(nav.scrollLeft).toBe(0);
    nav.focused = 2;
    reveal();
    // The link ends at 340 inside the strip, 40 more than the strip shows.
    expect(nav.scrollLeft).toBe(40);
  });

  it("moves only as far as is missing, to either side, and not at all for a whole link", () => {
    const { nav, reveal } = strip(LINKS);
    nav.scrollLeft = 100;
    nav.focused = 1;
    reveal();
    expect(nav.scrollLeft).toBe(84);
    nav.focused = 2;
    reveal();
    expect(nav.scrollLeft).toBe(84);
  });

  it("keeps the left edge of a link that is wider than the strip, however often it looks", () => {
    const { nav, reveal } = strip([{ left: 0, width: 60, active: true }, { left: 84, width: 420 }]);
    nav.focused = 1;
    for (const from of [0, 84, 200]) {
      nav.scrollLeft = from;
      reveal();
      expect(nav.scrollLeft).toBe(84);
      reveal();
      expect(nav.scrollLeft).toBe(84);
    }
  });

  it("stays where it is without an active or focused link", () => {
    const { nav, reveal } = strip([{ left: 280, width: 60 }]);
    reveal();
    expect(nav.scrollLeft).toBe(0);
  });
});

describe("focus in a tab strip", () => {
  let frames: Map<number, () => void>;
  beforeEach(() => {
    hooks.effects = [];
    frames = new Map();
    let last = 0;
    vi.stubGlobal("requestAnimationFrame", (run: () => void) => { frames.set(++last, run); return last; });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => { frames.delete(id); });
    return () => vi.unstubAllGlobals();
  });

  function shown() {
    const { nav, boxes } = strip(LINKS);
    const { props } = SectionNavScroll({ active: null, className: "", label: "탭", children: null }) as ReactElement<HTMLAttributes<HTMLElement>>;
    const focus = (index: number, visible = true) => {
      Object.assign(nav, { focused: index, visible });
      props.onFocus!({ target: boxes[index], currentTarget: nav } as never);
    };
    const nextFrame = () => { const due = [...frames.values()]; frames.clear(); due.forEach((run) => run()); };
    return { nav, props, focus, nextFrame };
  }

  it("shows the whole link at once and again after the browser's own scrolling", () => {
    const { nav, focus, nextFrame } = shown();
    focus(2);
    expect(nav.scrollLeft).toBe(40);
    nav.scrollLeft = 0;
    nextFrame();
    expect(nav.scrollLeft).toBe(40);
  });

  it("moves nothing for a pressed link", () => {
    const { nav, focus } = shown();
    nav.scrollLeft = 30;
    focus(2, false);
    expect(nav.scrollLeft).toBe(30);
    expect(frames.size).toBe(0);
  });

  it("forgets the second look when the focus leaves or the strip goes away", () => {
    const { props, focus } = shown();
    focus(2);
    focus(3);
    expect(frames.size).toBe(1);
    props.onBlur!({} as never);
    expect(frames.size).toBe(0);

    focus(2);
    // The first effect measures a mounted strip, the second only cleans up.
    (hooks.effects[1]!() as () => void)();
    expect(frames.size).toBe(0);
  });
});
