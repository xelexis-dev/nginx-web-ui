import { expect, it } from "vitest";
import { placeFloating } from "@repo/ui";

const point = (x: number, y: number) => ({ left: x, right: x, top: y, bottom: y });
const chart = { side: "above", align: "center", gap: 12 } as const;
const tip = { width: 166, height: 64 };

it.each([
  ["390, last point", 390, 374],
  ["390, first point", 390, 64],
  ["1440, right-column chart, last point", 1440, 1408],
  ["1440, full-width chart, first point", 1440, 296],
])("keeps the chart tooltip 16 inside the viewport (%s)", (_, width, x) => {
  const { left, top } = placeFloating(point(x, 400), tip, { width, height: 844 }, chart);
  expect(left).toBeGreaterThanOrEqual(16);
  expect(left + tip.width).toBeLessThanOrEqual(width - 16);
  expect(top).toBe(400 - 12 - tip.height);
});

it("centres the chart tooltip on its point away from the edges", () => {
  expect(placeFloating(point(700, 400), tip, { width: 1440, height: 900 }, chart).left).toBe(700 - 83);
});

it("flips to the side with room when the preferred side cannot hold the box", () => {
  expect(placeFloating(point(700, 40), tip, { width: 1440, height: 900 }, chart).top).toBe(40 + 12);
  const bubble = { width: 298, height: 24 };
  const infoTip = { side: "below", align: "start", gap: 8 } as const;
  const trigger = { left: 60, right: 84, top: 810, bottom: 834 };
  expect(placeFloating(trigger, bubble, { width: 390, height: 844 }, infoTip).top).toBe(810 - 8 - 24);
});

it("keeps the preferred side while the box fits there, and starts the InfoTip bubble at its trigger", () => {
  const trigger = { left: 60, right: 84, top: 500, bottom: 524 };
  expect(placeFloating(trigger, { width: 120, height: 24 }, { width: 1440, height: 844 }, { side: "below", align: "start", gap: 8 }))
    .toEqual({ left: 60, top: 532 });
});
