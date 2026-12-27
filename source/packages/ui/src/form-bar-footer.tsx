"use client";

import { useEffect, useRef, type ReactNode } from "react";
import styles from "./form-layout.module.css";

/** The upper and the lower edge of something in the window. */
interface Span {
  top: number;
  bottom: number;
}

/** The focus ring below a control: 2 wide, 2 away from it. */
const RING = 4;

/**
 * How far the page has to go up until the bar leaves the field alone. `spans` go from the whole field, with its name,
 * hint and error, down to the control: the first one that fits into the room counts. A control taller than the room
 * shows its upper edge, so that a second look moves nothing.
 */
export function coveredHeight(spans: Span[], room: Span): number {
  const height = room.bottom - room.top;
  if (height <= 0 || spans[0]!.bottom <= room.bottom) return 0;
  const span = spans.find(({ top, bottom }) => bottom - top <= height);
  const missing = span
    ? span.bottom - room.bottom
    : spans.at(-1)!.top - room.top;
  return missing < 1 ? 0 : Math.ceil(missing);
}

function around(span: Span, elements: Element[]): Span {
  return elements
    .map((element) => element.getBoundingClientRect())
    .filter((box) => box.height > 0)
    .reduce(
      (all, box) => ({
        top: Math.min(all.top, box.top),
        bottom: Math.max(all.bottom, box.bottom),
      }),
      span,
    );
}

function fieldSpans(control: HTMLElement): Span[] {
  const { top, bottom } = control.getBoundingClientRect();
  const own = { top, bottom: bottom + RING };
  const labels = [...((control as HTMLInputElement).labels ?? [])];
  const named = around(own, labels);
  // A checkbox of a group brings its own words, a button of a group needs those of the group.
  const field =
    control.closest(`.${styles.field}`) ??
    (labels.length ? null : control.closest(`.${styles.group}`));
  const words = (control.getAttribute("aria-describedby") ?? "")
    .split(" ")
    .flatMap((id) => (id && document.getElementById(id)) || [])
    .filter((element) => !element.matches('[role="tooltip"]'));
  return [around(named, field ? [field] : words), named, own];
}

/** Whether the bar saves this control. The bar of the node edit stands beside its form and names it by ID. */
function belongsTo(bar: HTMLElement, control: HTMLElement): boolean {
  const form =
    bar.closest("form") ??
    bar.querySelector<HTMLButtonElement>("button[form]")?.form;
  if (!form || bar.contains(control)) return false;
  if (!form.contains(control) && (control as HTMLInputElement).form !== form)
    return false;
  // A menu or a dialog over the page has a place of its own.
  for (
    let parent = control.parentElement;
    parent && parent !== form;
    parent = parent.parentElement
  )
    if (/fixed|absolute/.test(getComputedStyle(parent).position)) return false;
  return true;
}

/** An open dropdown list has the focus for its field, and only the field stands in the form. */
function fieldOf(target: HTMLElement): HTMLElement {
  return (
    target
      .closest("[data-floating-open]")
      ?.querySelector<HTMLElement>(':scope > [role="combobox"]') ?? target
  );
}

let inPlace = false;
/** Gives the focus to a field that may be out of view. Neither the browser nor the foot of its form goes there. */
export function focusInPlace(field: HTMLElement) {
  inPlace = true;
  field.focus({ preventScroll: true });
  inPlace = false;
}

/**
 * The sticky foot of a form. A browser does not scroll for a field that is inside the window but behind this bar, so
 * the foot looks after the browser's own scrolling and moves the page by what is missing. It follows the keyboard and
 * the focus a refused form sets; a pointer never moves the page.
 */
export function FormBarFooter({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    const bar = ref.current;
    if (!bar) return;
    let pointer = false;
    let focused: HTMLElement | null = null;
    let control: HTMLElement | null = null;
    let frame = 0;

    const reveal = () => {
      if (!control) return;
      const view = window.visualViewport;
      const viewTop = view?.offsetTop ?? 0;
      const topbar = parseFloat(
        getComputedStyle(bar).getPropertyValue("--shell-topbar-height"),
      );
      const missing = coveredHeight(fieldSpans(control), {
        top: Math.max(viewTop, topbar || 0),
        bottom: Math.min(
          bar.getBoundingClientRect().top,
          viewTop + (view?.height ?? window.innerHeight),
        ),
      });
      if (missing) window.scrollBy({ top: missing, behavior: "instant" });
    };
    const look = () => {
      cancelAnimationFrame(frame);
      if (control) frame = requestAnimationFrame(reveal);
    };
    const leave = () => {
      cancelAnimationFrame(frame);
      control = null;
    };
    const onFocusIn = ({ target }: FocusEvent) => {
      const field = target instanceof HTMLElement ? fieldOf(target) : null;
      // The window came back to the front: nobody moved the focus. A list that closed meanwhile left it to its field.
      if (field === focused) return;
      focused = field;
      control =
        field && !pointer && !inPlace && belongsTo(bar, field) ? field : null;
      look();
    };
    const onFocusOut = ({ target }: FocusEvent) => {
      // A window that goes to the back keeps its active element.
      if (document.activeElement === target) return;
      focused = null;
      leave();
    };
    const onPointer = () => {
      pointer = true;
      leave();
    };
    // A refused form sets the focus itself, also after a press on its button.
    const onOther = () => {
      pointer = false;
    };

    const stop = new AbortController();
    const options = { capture: true, passive: true, signal: stop.signal };
    document.addEventListener("focusin", onFocusIn, options);
    document.addEventListener("focusout", onFocusOut, options);
    document.addEventListener("pointerdown", onPointer, options);
    document.addEventListener("wheel", leave, options);
    for (const type of ["keydown", "submit", "invalid"])
      document.addEventListener(type, onOther, options);
    window.addEventListener("resize", look, options);
    window.visualViewport?.addEventListener("resize", look, options);
    const observer = new ResizeObserver(look);
    observer.observe(bar);
    return () => {
      leave();
      stop.abort();
      observer.disconnect();
    };
  }, []);
  return (
    <footer ref={ref} className={styles.formBar}>
      {children}
    </footer>
  );
}
