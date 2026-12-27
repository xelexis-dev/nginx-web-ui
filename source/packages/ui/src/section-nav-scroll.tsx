"use client";

import { useEffect, useRef, type ReactNode } from "react";

/**
 * Shows the link that has the keyboard focus, else the active one, whole. Only the strip moves, never the page.
 * A link wider than the strip always shows its left edge, so that a second look at it moves nothing.
 */
export function revealLink(nav: HTMLElement) {
  const link =
    nav.querySelector<HTMLElement>("a:focus-visible") ??
    nav.querySelector<HTMLElement>('[aria-current="page"]');
  if (!link) return;
  const outer = nav.getBoundingClientRect();
  const inner = link.getBoundingClientRect();
  if (inner.left < outer.left || inner.width > outer.width)
    nav.scrollLeft += inner.left - outer.left;
  else if (inner.right > outer.right)
    nav.scrollLeft += inner.right - outer.right;
}

/** Keeps the server-rendered links and only owns scrolling and keyboard focus. */
export function SectionNavScroll({
  active,
  className,
  label,
  children,
}: {
  active: string | null;
  className: string;
  label: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLElement>(null);
  const frame = useRef(0);
  useEffect(() => {
    const nav = ref.current;
    if (!nav) return;
    const reveal = () => revealLink(nav);
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(nav);
    return () => observer.disconnect();
  }, [active]);
  useEffect(() => () => cancelAnimationFrame(frame.current), []);
  return (
    <nav
      ref={ref}
      className={className}
      data-variant="tabs"
      aria-label={label}
      onFocus={(event) => {
        // A pressed link stays where it is under the pointer.
        if (!event.target.matches("a:focus-visible")) return;
        const nav = event.currentTarget;
        revealLink(nav);
        // Some browsers scroll for the focus only after this event.
        cancelAnimationFrame(frame.current);
        frame.current = requestAnimationFrame(() => revealLink(nav));
      }}
      onBlur={() => cancelAnimationFrame(frame.current)}
      onKeyDown={(event) => {
        if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)
          return;
        const links = [
          ...event.currentTarget.querySelectorAll<HTMLAnchorElement>("a[href]"),
        ];
        const index = links.indexOf(event.target as HTMLAnchorElement);
        if (index < 0) return;
        const next =
          event.key === "Home"
            ? 0
            : event.key === "End"
              ? links.length - 1
              : event.key === "ArrowRight"
                ? (index + 1) % links.length
                : event.key === "ArrowLeft"
                  ? (index + links.length - 1) % links.length
                  : undefined;
        if (next === undefined) return;
        event.preventDefault();
        links[next]?.focus();
      }}
    >
      {children}
    </nav>
  );
}
