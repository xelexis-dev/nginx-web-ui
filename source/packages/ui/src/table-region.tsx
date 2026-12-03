"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";

/**
 * The table's horizontal scroll region. It is a tab stop only while its table overflows, so the
 * keyboard reaches the first row directly when nothing scrolls (DESIGN C16: only overflowing panes
 * become tab stops).
 */
export function TableRegion({
  label,
  className,
  children,
}: {
  label: string;
  className?: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [overflowing, setOverflowing] = useState(false);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const measure = () => setOverflowing(element.scrollWidth > element.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    if (element.firstElementChild) observer.observe(element.firstElementChild);
    return () => observer.disconnect();
  }, []);
  return (
    <div
      ref={ref}
      className={className}
      role="region"
      aria-label={label}
      tabIndex={overflowing ? 0 : undefined}
    >
      {children}
    </div>
  );
}
