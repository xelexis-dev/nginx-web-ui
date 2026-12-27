import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Web tests have no DOM: the measured width and the hovered bucket stand in here.
const h = vi.hoisted(() => ({ width: 900, hover: null as number | null }));
vi.mock("react", async (original) => {
  const react = await original<typeof import("react")>();
  return {
    ...react,
    useState: (initial: unknown) =>
      react.useState(initial === 0 ? h.width : initial === null ? h.hover : initial),
  };
});
import { TimeZoneProvider } from "@/components/time/time";
import { TimeSeriesChart } from "./time-series-chart";

const HOUR = 3_600_000;

function draw(from: string, buckets: number, stepMs = HOUR, zone = "Asia/Seoul") {
  const start = Date.parse(from);
  return renderToStaticMarkup(
    <TimeZoneProvider zone={zone}>
      <TimeSeriesChart
        times={Array.from({ length: buckets }, (_, i) => start + i * stepMs)}
        series={[{ key: "a", label: "활성 연결", points: Array.from({ length: buckets }, () => 1) }]}
      />
    </TimeZoneProvider>,
  );
}

/** The labels under the plot: the text of the tick and the date below it, if it carries one. */
const xTicks = (html: string) =>
  Array.from(
    html.matchAll(/<text[^>]* y="(\d+)" text-anchor="(?:start|middle|end)">([^<]*)(?:<tspan[^>]* dy="16">([^<]*)<\/tspan>)?<\/text>/g),
    ([, y, text, date]) => ({ y: Number(y), text, date }),
  );

beforeEach(() => {
  h.width = 900;
  h.hover = null;
});

describe("the dates under the time axis", () => {
  it("stand under the first tick and the first tick of the new day", () => {
    const ticks = xTicks(draw("2026-12-23T09:00:00+09:00", 25));
    expect(ticks.map((t) => [t.text, t.date])).toEqual([
      ["09:00", "12-23"], ["14:00", undefined], ["19:00", undefined],
      ["23:00", undefined], ["04:00", "12-24"], ["09:00", undefined],
    ]);
    // The second line ends where the only line of other charts stands (184 of 192).
    expect(ticks.every((t) => t.y === 168)).toBe(true);
  });

  it("stand under both ticks of a narrow chart", () => {
    h.width = 240;
    expect(xTicks(draw("2026-12-23T09:00:00+09:00", 25)).map((t) => [t.text, t.date])).toEqual([
      ["09:00", "12-23"], ["09:00", "12-24"],
    ]);
  });

  it("follow the day of the installation's zone", () => {
    // 09:00 to 21:00 in Seoul is one day there and two in Los Angeles.
    const from = "2026-12-23T09:00:00+09:00";
    expect(xTicks(draw(from, 13)).every((t) => t.date === undefined)).toBe(true);
    expect(xTicks(draw(from, 13, HOUR, "America/Los_Angeles")).map((t) => t.date).filter(Boolean)).toEqual(["12-22", "12-23"]);
  });

  it("stay away within one day, and the plot keeps its height", () => {
    const ticks = xTicks(draw("2026-12-23T09:00:00+09:00", 7));
    expect(ticks.map((t) => t.text)).toEqual(["09:00", "10:00", "11:00", "13:00", "14:00", "15:00"]);
    expect(ticks.every((t) => t.date === undefined && t.y === 184)).toBe(true);
  });

  it("stay away over seven days, where the ticks are dates themselves", () => {
    const ticks = xTicks(draw("2026-12-17T09:00:00+09:00", 169));
    expect(ticks[0]!.text).toBe("12-17");
    expect(ticks.at(-1)!.text).toBe("12-24");
    expect(ticks.every((t) => t.date === undefined && t.y === 184)).toBe(true);
  });
});

describe("the labels of the value axis", () => {
  const drawRate = (axisFormat?: (value: number) => string) => renderToStaticMarkup(
    <TimeZoneProvider zone="Asia/Seoul">
      <TimeSeriesChart
        times={[0, HOUR]}
        series={[{ key: "a", label: "드롭/초", points: [0, 1 / 300] }]}
        format={(value) => value.toPrecision(2)}
        axisFormat={axisFormat}
        summarize="values"
        ariaLabel="추이"
      />
    </TimeZoneProvider>,
  );
  const yTicks = (html: string) =>
    Array.from(html.matchAll(/<text[^>]*dominant-baseline="middle"[^>]*>([^<]*)</g), ([, text]) => text);

  it("follow their own format, the values in the tooltip and the name keep theirs", () => {
    h.hover = 1;
    const html = drawRate((value) => value.toFixed(2));
    expect(yTicks(html)).toEqual(["0.000", "0.001", "0.002", "0.003", "0.004"]);
    expect(html.split('role="status"')[1]).toContain("0.0033");
    expect(html).toContain("최고 0.0033");
  });

  it("follow the format of the values when they have none", () => {
    expect(yTicks(drawRate())).toEqual(["0.0000", "0.0010", "0.0020", "0.0030", "0.0040"]);
  });
});

describe("the time in the tooltip", () => {
  const tooltip = (html: string) => html.split('role="status"')[1]!.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");
  // 2026-11-01 in Los Angeles: 01:00 comes twice.
  const from = "2026-11-01T07:00:00Z";

  it("carries the offset on the day the clocks change, so equal clock times differ", () => {
    h.hover = 1;
    expect(tooltip(draw(from, 6, HOUR, "America/Los_Angeles"))).toContain("2026-11-01 01:00 UTC-7");
    h.hover = 2;
    expect(tooltip(draw(from, 6, HOUR, "America/Los_Angeles"))).toContain("2026-11-01 01:00 UTC-8");
  });

  it("carries none where one offset holds for the whole chart", () => {
    h.hover = 1;
    const text = tooltip(draw(from, 6));
    expect(text).toContain("2026-11-01 17:00");
    expect(text).not.toContain("UTC");
  });
});
