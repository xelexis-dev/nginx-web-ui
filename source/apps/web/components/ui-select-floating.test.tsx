import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { Select } from "@repo/ui";
import styles from "../../../packages/ui/src/select.module.css";

const hooks = vi.hoisted(() => ({
  stateIndex: 0,
  refIndex: 0,
  callbackIndex: 0,
  open: true,
  /** Whether the list has a search field, and what is typed there. */
  search: false,
  query: "",
  close: vi.fn(),
  refs: [] as unknown[],
  /** The same object in every render of a test, as React keeps it. */
  kept: [] as { current: unknown }[],
  /** With the dependencies they were made of: a callback stays the same until one of them changes. */
  callbacks: [] as { callback: unknown; deps: readonly unknown[] }[],
  layout: [] as (() => void | (() => void))[],
  layoutDeps: undefined as readonly unknown[] | undefined,
  /** Whether a dependency of the layout effect has changed with the last render. */
  due: false,
}));

vi.mock("react", async (original) => {
  const react = await original<typeof import("react")>();
  const same = (last: readonly unknown[] | undefined, deps: readonly unknown[]) =>
    last !== undefined && deps.every((value, index) => Object.is(value, last[index]));
  return {
    ...react,
    useState: (initial: unknown) => {
      const state = react.useState(initial);
      const at = hooks.stateIndex++;
      if (at === 1) return [hooks.open ? hooks.search : null, hooks.close];
      return at === 2 ? [hooks.query, () => {}] : state;
    },
    useRef: () => {
      const at = hooks.refIndex++;
      return (hooks.kept[at] ??= { current: hooks.refs[at] });
    },
    useCallback: (callback: unknown, deps: readonly unknown[]) => {
      const at = hooks.callbackIndex++;
      if (!same(hooks.callbacks[at]?.deps, deps)) hooks.callbacks[at] = { callback, deps };
      return hooks.callbacks[at]!.callback;
    },
    useLayoutEffect: (effect: () => void | (() => void), deps?: readonly unknown[]) => {
      hooks.due = !deps || !same(hooks.layoutDeps, deps);
      hooks.layoutDeps = deps;
      hooks.layout.push(effect);
    },
  };
});

const role = { label: "viewer", value: "viewer" };
const manyRoles = [role, ...[1, 2, 3, 4, 5, 6].map((at) => ({ label: `role ${at}`, value: `role-${at}` }))];
let options: { label: string; value: string }[];
let cleanup: void | (() => void);
const focus = vi.fn();
const trigger = {
  focus, getBoundingClientRect: () => anchor, isConnected: true, matches: () => false, closest: () => null,
};
const list = { scrollTop: 0, offsetWidth: 100, clientWidth: 100 };
const root = { contains: (element: unknown) => element === list || element === trigger };
const measure = vi.fn();
const box = {
  style: { left: "", top: "", width: "", minWidth: "", maxWidth: "", maxHeight: "" },
  // Where the browser really puts the box: counted from its containing block, which is not always the viewport.
  getBoundingClientRect: () => {
    measure();
    return {
      left: origin.left + (Number.parseFloat(box.style.left) || 0),
      top: origin.top + (Number.parseFloat(box.style.top) || 0),
      width: Math.min(
        Number.parseFloat(box.style.width) || intrinsicWidth,
        Number.parseFloat(box.style.maxWidth) || Infinity,
      ) - origin.lost,
      height: boxHeight,
    };
  },
};
let origin: { left: number; top: number; lost: number };
let anchor: ReturnType<typeof bounds>;
let boxHeight: number;
let intrinsicWidth: number;
let frame: (() => void) | undefined;
let intersect: (entry: { isIntersecting: boolean; intersectionRect: { width: number; height: number } }) => void;

function bounds(top: number, left = 8) {
  return { top, bottom: top + 28, left, right: left + 148, width: 148, height: 28 };
}

function render() {
  hooks.stateIndex = hooks.refIndex = hooks.callbackIndex = hooks.layout.length = 0;
  hooks.search = options.length > 5;
  return renderToStaticMarkup(<Select options={options} defaultValue="viewer" name="role" />);
}

/** A render and its layout effect. As in React, the effect runs again only after a change of what it depends on. */
function commit() {
  render();
  if (!hooks.due) return;
  cleanup?.();
  cleanup = hooks.layout[0]!();
}

function openList() {
  hooks.open = true;
  commit();
}

function closeList() {
  hooks.open = false;
  commit();
}

beforeEach(() => {
  hooks.open = true;
  hooks.query = "";
  hooks.callbacks = [];
  hooks.layoutDeps = undefined;
  options = [role];
  cleanup = undefined;
  hooks.close.mockClear();
  focus.mockClear();
  measure.mockReset();
  list.scrollTop = 0;
  list.clientWidth = list.offsetWidth;
  hooks.refs = [root, null, trigger, list, box];
  hooks.kept = [];
  Object.assign(box.style, { left: "", top: "", width: "", minWidth: "", maxWidth: "", maxHeight: "" });
  origin = { left: 0, top: 0, lost: 0 };
  anchor = bounds(100);
  boxHeight = 100;
  intrinsicWidth = 90;
  frame = undefined;
  vi.stubGlobal("document", { documentElement: { clientWidth: 390, clientHeight: 600 } });
  vi.stubGlobal("requestAnimationFrame", (callback: () => void) => {
    frame = callback;
    return 1;
  });
  vi.stubGlobal("cancelAnimationFrame", () => { frame = undefined; });
  vi.stubGlobal("IntersectionObserver", class {
    constructor(callback: (entries: unknown[]) => void) { intersect = (entry) => callback([entry]); }
    observe() {}
    disconnect() {}
  });
});
afterEach(() => vi.unstubAllGlobals());

it("floats every open list, keeps the form value and marks only the open one", () => {
  const html = render();
  expect(html).toContain(`class="${styles.popover}"`);
  expect(html).toContain("data-floating-open");
  expect(html).toContain('name="role" value="viewer"');

  hooks.open = false;
  expect(render()).not.toContain("data-floating-open");
  expect(hooks.layout[0]!()).toBeUndefined();
  expect(frame).toBeUndefined();
});

it("uses the trigger's exact left and width, flips above, and limits height to that side", () => {
  openList();
  expect(box.style).toMatchObject({ left: "8px", width: "148px", top: "132px", maxHeight: "min(var(--size-pop-max-h), 452px)" });

  anchor = bounds(510);
  frame!();
  expect(box.style.top).toBe("406px");

  anchor = bounds(300);
  boxHeight = 320;
  frame!();
  expect(box.style.top).toBe("16px");
  expect(box.style.maxHeight).toBe("min(var(--size-pop-max-h), 280px)");
  closeList();
  expect(frame).toBeUndefined();
});

it("keeps the side of the opening while typing changes the list, until the field or the window moves", () => {
  anchor = bounds(400);
  boxHeight = 320;
  options = manyRoles;
  openList();
  const typed = (height: 100 | 320) => {
    // One of the seven roles is left, or all of them.
    hooks.query = height === 100 ? "viewer" : "";
    boxHeight = height;
    commit();
  };
  expect(box.style.top).toBe("76px");

  // 100 would fit into the 152 below the field.
  typed(100);
  expect(box.style.top).toBe("296px");
  expect(box.style.maxHeight).toBe("min(var(--size-pop-max-h), 380px)");
  typed(320);
  expect(box.style.top).toBe("76px");

  // The page is scrolled by one with the short list open: the side is chosen again, and kept when the list grows.
  typed(100);
  anchor = bounds(401);
  frame!();
  expect(box.style.top).toBe("433px");
  typed(320);
  expect(box.style.top).toBe("433px");
  expect(box.style.maxHeight).toBe("min(var(--size-pop-max-h), 151px)");

  // The window too: 100 no longer fits below the field.
  typed(100);
  vi.stubGlobal("document", { documentElement: { clientWidth: 390, clientHeight: 540 } });
  frame!();
  expect(box.style.top).toBe("297px");
});

it("keeps the expanded width while filtering and caps it again when the viewport shrinks", () => {
  options = manyRoles;
  anchor = bounds(100, 220);
  intrinsicWidth = 200;
  list.clientWidth = 85;
  openList();
  expect(box.style).toMatchObject({ left: "159px", width: "215px" });

  hooks.query = "viewer";
  intrinsicWidth = 90;
  list.clientWidth = 100;
  commit();
  expect(box.style).toMatchObject({ left: "159px", width: "215px" });

  vi.stubGlobal("document", { documentElement: { clientWidth: 230, clientHeight: 600 } });
  frame!();
  expect(box.style).toMatchObject({ left: "16px", width: "198px" });
});

it("reserves a new scrollbar after a height change without shrinking while filtering", () => {
  options = manyRoles;
  intrinsicWidth = 200;
  openList();
  expect(box.style.width).toBe("200px");

  hooks.query = "role";
  commit();
  expect(box.style.width).toBe("200px");

  vi.stubGlobal("document", { documentElement: { clientWidth: 390, clientHeight: 230 } });
  list.clientWidth = 85;
  frame!();
  expect(box.style.width).toBe("215px");

  hooks.query = "role 1";
  intrinsicWidth = 90;
  list.clientWidth = 100;
  commit();
  expect(box.style.width).toBe("215px");
});

it("chooses the side anew at every opening", () => {
  anchor = bounds(400);
  openList();
  expect(box.style.top).toBe("432px");

  closeList();
  boxHeight = 320;
  openList();
  expect(box.style.top).toBe("76px");
});

it("follows a field that moves without a scroll or resize event, and measures only then", () => {
  openList();
  measure.mockClear();
  frame!();
  frame!();
  expect(measure).not.toHaveBeenCalled();

  // A notice appears above the field, then a scroll bar takes 15 from the page.
  anchor = bounds(164);
  frame!();
  expect(box.style.top).toBe("196px");
  vi.stubGlobal("document", { documentElement: { clientWidth: 375, clientHeight: 600 } });
  anchor = bounds(164, 0.5);
  frame!();
  expect(box.style.left).toBe("0.5px");
  expect(box.style.width).toBe("148px");
});

it("keeps the scroll position of a shortened list when its field moves", () => {
  // Without its cap the list is taller and the browser limits the position to the smaller maximum.
  measure.mockImplementation(() => {
    if (!box.style.maxHeight) list.scrollTop = Math.min(list.scrollTop, 40);
  });
  boxHeight = 320;
  anchor = bounds(300);
  openList();
  list.scrollTop = 180;
  anchor = bounds(280);
  frame!();
  expect(list.scrollTop).toBe(180);
});

it("meets the edges of the field when an ancestor moves the fixed box or the width is rounded", () => {
  origin = { left: 240.5, top: 96.25, lost: 0.25 };
  anchor = bounds(200, 300.25);
  openList();
  const placed = box.getBoundingClientRect();
  expect(placed.left).toBe(anchor.left);
  expect(placed.width).toBe(anchor.width);
  expect(placed.top).toBe(anchor.bottom + 4);
});

it.each(["viewport", "ancestor"])("closes when clipped by the %s and gives the focus back without moving the page", (where) => {
  const leaveView = () => {
    openList();
    if (where === "viewport") {
      anchor = bounds(620);
      frame!();
    } else {
      intersect({ isIntersecting: false, intersectionRect: { width: 0, height: 0 } });
    }
    closeList();
  };
  vi.stubGlobal("document", { documentElement: { clientWidth: 390, clientHeight: 600 }, activeElement: list });
  leaveView();
  expect(hooks.close).toHaveBeenCalledWith(null);
  expect(focus.mock.calls).toEqual([[{ preventScroll: true }]]);

  // A focus that is somewhere else already stays there.
  hooks.close.mockClear();
  focus.mockClear();
  anchor = bounds(100);
  vi.stubGlobal("document", { documentElement: { clientWidth: 390, clientHeight: 600 }, activeElement: {} });
  leaveView();
  expect(hooks.close).toHaveBeenCalledWith(null);
  expect(focus).not.toHaveBeenCalled();
});
