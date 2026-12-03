/** A floating box against the viewport (DESIGN.md C20 floating boxes): the InfoTip bubble and the chart tooltip. */
export interface FloatingRect {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

const INSET = 16;

/**
 * Viewport coordinates for a `position: fixed` box: on its preferred side of the anchor when it fits there,
 * otherwise on the side with more room; start-aligned or centred on the anchor; then kept 16 inside the viewport.
 */
export function placeFloating(
  anchor: FloatingRect,
  size: { width: number; height: number },
  viewport: { width: number; height: number },
  { side, align, gap }: { side: "above" | "below"; align: "start" | "center"; gap: number },
): { left: number; top: number } {
  const room = {
    above: anchor.top - gap - INSET,
    below: viewport.height - anchor.bottom - gap - INSET,
  };
  const other = side === "below" ? "above" : "below";
  const use = room[side] >= size.height || room[side] >= room[other] ? side : other;
  const top = use === "below" ? anchor.bottom + gap : anchor.top - gap - size.height;
  const left = align === "start" ? anchor.left : (anchor.left + anchor.right - size.width) / 2;
  const inside = (value: number, extent: number, box: number) =>
    Math.max(INSET, Math.min(value, extent - INSET - box));
  return {
    left: inside(left, viewport.width, size.width),
    top: inside(top, viewport.height, size.height),
  };
}

/** The visible viewport, without a classic scrollbar. */
export function viewportSize() {
  const root = document.documentElement;
  return { width: root.clientWidth, height: root.clientHeight };
}
