import { beforeEach, describe, expect, it, vi } from "vitest";
import { FormBarFooter, coveredHeight, focusInPlace } from "../../../packages/ui/src/form-bar-footer";
import styles from "../../../packages/ui/src/form-layout.module.css";

const hooks = vi.hoisted(() => ({ bar: null as unknown, effects: [] as (() => void | (() => void))[] }));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useRef: () => ({ current: hooks.bar }),
  useEffect: (effect: () => void | (() => void)) => { hooks.effects.push(effect); },
}));

describe("how far a covered field is moved", () => {
  const room = { top: 48, bottom: 564 };
  const spans = (top: number, control: number, bottom: number) =>
    [{ top, bottom }, { top, bottom: control }, { top: top + 20, bottom: control }];

  it.each([
    ["a whole field above the bar", spans(400, 460, 500), room, 0],
    ["a field that ends at the bar", spans(480, 540, 564), room, 0],
    ["a field behind the bar", spans(550, 606, 630), room, 66],
    ["a hint behind the bar", spans(500, 556, 580), room, 16],
    ["a part of a pixel", spans(500, 556, 564.4), room, 0],
    // 600 do not fit into 516: the control and its name count.
    ["a field that is too tall, its control covered", spans(520, 580, 1120), room, 16],
    ["a field that is too tall, its control in view", spans(300, 360, 900), room, 0],
    // Nothing fits: the upper edge of the control, and a second look stays there.
    ["a control that is too tall", spans(300, 1100, 1120), room, 272],
    ["the same control after the move", spans(28, 828, 848), room, 0],
    ["no room between the two bars", spans(300, 360, 400), { top: 200, bottom: 180 }, 0],
  ])("%s", (_name, given, between, expected) => {
    expect(coveredHeight(given, between)).toBe(expected);
  });
});

/** A box of the page. `top` counts from the start of the page, a sticky one stays in the window. */
class Box {
  parentElement: Box | null = null;
  labels: Box[] | undefined;
  form: Box | undefined;
  constructor(
    readonly kind: string, readonly top: number, readonly height: number,
    readonly children: Box[] = [], readonly extra: { position?: string; described?: string; id?: string } = {},
  ) {
    for (const child of children) child.parentElement = this;
  }
  getBoundingClientRect() {
    const top = this.extra.position === "sticky" ? this.top : this.top - page.scrolled;
    return { top, bottom: top + this.height, height: this.height };
  }
  contains(other: Box | null): boolean {
    for (let box = other; box; box = box.parentElement) if (box === this) return true;
    return false;
  }
  closest(selector: string): Box | null {
    const kind = selector === `.${styles.field}` ? "field" : selector === `.${styles.group}` ? "group" : selector;
    return this.kind === kind ? this : this.parentElement?.closest(selector) ?? null;
  }
  querySelector(selector: string) {
    if (selector === ':scope > [role="combobox"]') return this.children.find((child) => child.kind === "combobox") ?? null;
    return selector === "button[form]" ? this.children.find((child) => child.form) ?? null : null;
  }
  matches(selector: string) { return selector === '[role="tooltip"]' && this.kind === "tooltip"; }
  getAttribute(name: string) { return name === "aria-describedby" ? this.extra.described ?? null : null; }
}

const page = { scrolled: 0, active: null as Box | null, words: [] as Box[] };
let listeners: Map<string, (event: { target: Box | null }) => void>;
let frames: Map<number, () => void>;
let barResized: () => void;
const scrollBy = vi.fn(({ top }: { top: number }) => { page.scrolled += top; });

beforeEach(() => {
  Object.assign(page, { scrolled: 0, active: null, words: [] });
  hooks.effects = [];
  listeners = new Map();
  frames = new Map();
  scrollBy.mockClear();
  let last = 0;
  const target = (prefix: string) => ({
    addEventListener: (type: string, run: () => void, { signal }: { signal: AbortSignal }) => {
      listeners.set(prefix + type, run);
      signal.addEventListener("abort", () => listeners.delete(prefix + type));
    },
  });
  vi.stubGlobal("HTMLElement", Box);
  vi.stubGlobal("window", { ...target("window:"), innerHeight: 620, scrollBy, visualViewport: { ...target("view:"), offsetTop: 0, height: 620 } });
  vi.stubGlobal("document", {
    ...target(""),
    get activeElement() { return page.active; },
    getElementById: (id: string) => page.words.find((box) => box.extra.id === id) ?? null,
  });
  vi.stubGlobal("getComputedStyle", (box: Box) => ({ position: box.extra.position ?? "static", getPropertyValue: () => " 48px" }));
  vi.stubGlobal("requestAnimationFrame", (run: () => void) => { frames.set(++last, run); return last; });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => { frames.delete(id); });
  vi.stubGlobal("ResizeObserver", class {
    constructor(run: () => void) { barResized = run; }
    observe() {}
    disconnect() {}
  });
  return () => vi.unstubAllGlobals();
});

const fire = (type: string, target: Box | null = null) => listeners.get(type)?.({ target });
const nextFrame = () => { const due = [...frames.values()]; frames.clear(); due.forEach((run) => run()); };
/** The browser gives the focus on; what had it hears of that first. */
function focus(target: Box) {
  const before = page.active;
  page.active = null;
  if (before) fire("focusout", before);
  page.active = target;
  fire("focusin", target);
  nextFrame();
}
function tab(target: Box) {
  fire("keydown");
  focus(target);
}

/** The drawn case: the window is 620 high and the bar starts at 564. The label is 20 high, the hint ends at 640. */
function shown({ sibling = false } = {}) {
  const name = new Box("input", 460, 36);
  const domains = new Box("input", 570, 36);
  const nameField = new Box("field", 440, 60, [name]);
  const domainsField = new Box("field", 550, 90, [domains]);
  const save = new Box("button", 574, 36, [], { position: "sticky" });
  const bar = new Box("footer", 564, 56, [save], { position: "sticky" });
  const form = new Box("form", 100, 900, sibling ? [nameField, domainsField] : [nameField, domainsField, bar]);
  if (sibling) save.form = form;
  hooks.bar = bar;
  FormBarFooter({ children: null });
  const unmount = hooks.effects[0]!() as () => void;
  return { name, domains, form, save, bar, unmount };
}

describe("the field with the focus and the save bar", () => {
  it.each([false, true])("shows the whole field above the bar, also for a bar beside its form (%s)", (sibling) => {
    const { name, domains } = shown({ sibling });
    tab(name);
    expect(scrollBy).not.toHaveBeenCalled();
    tab(domains);
    // The hint ends at 640, the bar starts at 564.
    expect(scrollBy.mock.calls).toEqual([[{ top: 76, behavior: "instant" }]]);
  });

  it("never moves the page for a pointer, but does for the next key", () => {
    const { name, domains } = shown();
    fire("pointerdown", domains);
    focus(domains);
    barResized();
    nextFrame();
    expect(scrollBy).not.toHaveBeenCalled();
    tab(name);
    tab(domains);
    expect(scrollBy).toHaveBeenCalledOnce();
  });

  it.each(["submit", "invalid"])("follows the focus of a refused form after a press on its button (%s)", (refusal) => {
    const { domains, save } = shown();
    fire("pointerdown", save);
    focus(save);
    fire(refusal);
    focus(domains);
    expect(scrollBy).toHaveBeenCalledOnce();
  });

  it("leaves the bar's own buttons, other forms and open menus alone", () => {
    const { save, form } = shown();
    const outside = new Box("button", 570, 36);
    const option = new Box("input", 570, 36);
    const menu = new Box("menu", 560, 200, [option], { position: "fixed" });
    menu.parentElement = form;
    for (const target of [save, outside, option]) tab(target);
    expect(scrollBy).not.toHaveBeenCalled();
  });

  it.each(["listbox", "search"])("shows the field of a dropdown that opens by keyboard after the page was scrolled (%s)", (kind) => {
    const { form } = shown();
    // The focus goes to the list or to its search box, both in a fixed box beside the field.
    const trigger = new Box("combobox", 580, 36);
    const inner = new Box(kind, 300, 32);
    const popover = new Box("popover", 290, 280, [inner], { position: "fixed" });
    const select = new Box("[data-floating-open]", 580, 36, [trigger, popover]);
    select.parentElement = form;
    fire("pointerdown", trigger);
    focus(trigger);
    focus(inner);
    expect(scrollBy).not.toHaveBeenCalled();

    // The field ends at 616 and its ring at 620, the bar starts at 564.
    const moved = [{ top: 56, behavior: "instant" }];
    tab(trigger);
    expect(scrollBy.mock.calls).toEqual([moved]);
    fire("wheel");
    page.scrolled = 0;
    tab(inner);
    expect(scrollBy.mock.calls).toEqual([moved, moved]);
  });

  it("leaves the page alone when a field out of view takes its focus back, until the next key moves it", () => {
    const { name, domains } = shown();
    fire("keydown");
    const calm = vi.fn(() => focus(domains));
    focusInPlace({ focus: calm } as unknown as HTMLElement);
    expect(calm).toHaveBeenCalledExactlyOnceWith({ preventScroll: true });
    barResized();
    nextFrame();
    expect(scrollBy).not.toHaveBeenCalled();
    tab(name);
    tab(domains);
    expect(scrollBy).toHaveBeenCalledOnce();
  });

  it("leaves the page alone when a list closed behind another window and its field has the focus on the way back", () => {
    const { form, name } = shown();
    const trigger = new Box("combobox", 580, 36);
    const list = new Box("listbox", 300, 32);
    const popover = new Box("popover", 290, 280, [list], { position: "fixed" });
    const select = new Box("[data-floating-open]", 580, 36, [trigger, popover]);
    select.parentElement = form;
    tab(trigger);
    tab(list);
    const moves = scrollBy.mock.calls.length;
    fire("wheel");
    page.scrolled = 0;

    // The window goes to the back: the event comes, the active element stays, and the list goes to its field unheard.
    fire("focusout", list);
    page.active = trigger;
    select.children.pop();
    // The window is in front again.
    fire("focusin", trigger);
    nextFrame();
    barResized();
    nextFrame();
    expect(scrollBy).toHaveBeenCalledTimes(moves);
    tab(name);
    tab(trigger);
    expect(scrollBy).toHaveBeenCalledTimes(moves + 1);
  });

  it("brings the words of a checkbox and of a button in a group, never an open explanation", () => {
    const { form } = shown();
    const box = new Box("input", 540, 16, [], { described: "tip error" });
    box.labels = [new Box("label", 530, 40, [box])];
    const button = new Box("button", 700, 32);
    const group = new Box("group", 500, 300, [box.labels[0]!, button]);
    group.parentElement = form;
    page.words = [new Box("tooltip", 540, 400, [], { id: "tip" }), new Box("p", 580, 16, [], { id: "error" })];
    tab(box);
    expect(scrollBy).toHaveBeenLastCalledWith({ top: 32, behavior: "instant" });
    tab(button);
    // The group ends at 800, and 32 are done.
    expect(scrollBy).toHaveBeenLastCalledWith({ top: 204, behavior: "instant" });
  });

  it("looks again when the bar or the window changes, until the reader scrolls or leaves", () => {
    const { domains } = shown();
    tab(domains);
    const again = () => { page.scrolled = 0; barResized(); nextFrame(); fire("window:resize"); nextFrame(); };
    again();
    expect(scrollBy).toHaveBeenCalledTimes(2);
    fire("wheel");
    again();
    expect(scrollBy).toHaveBeenCalledTimes(2);
    tab(domains);
    expect(scrollBy).toHaveBeenCalledTimes(3);
    tab(new Box("button", 20, 36));
    again();
    expect(scrollBy).toHaveBeenCalledTimes(3);
  });

  it("stays where the reader left it when the window comes back", () => {
    const { domains } = shown();
    fire("pointerdown", domains);
    focus(domains);
    fire("keydown");
    // The element stays the active one while another window is in front.
    fire("focusout", domains);
    fire("focusin", domains);
    nextFrame();
    expect(scrollBy).not.toHaveBeenCalled();
  });

  it("forgets a pending look and every listener when the form goes away", () => {
    const { domains, unmount } = shown();
    fire("keydown");
    page.active = domains;
    fire("focusin", domains);
    expect(frames.size).toBe(1);
    unmount();
    expect(frames.size).toBe(0);
    expect(listeners.size).toBe(0);
  });
});
