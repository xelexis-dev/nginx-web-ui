import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

// Web tests have no DOM, so effects run directly.
const h = vi.hoisted(() => ({
  cleanups: [] as Array<() => void>,
  publish: vi.fn(),
  assign: vi.fn(),
  /** Setter of the range and of the loading flag. */
  other: vi.fn(),
  data: null as unknown,
  error: null as string | null,
  loading: true,
  rendering: false,
  /** The view's own states by call order, for a test that keeps them from one draw to the next. */
  kept: null as unknown[] | null,
  slot: 0,
  /** The query of the address as the router knows it. */
  search: "",
}));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(h.search) }));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useState: (initial: unknown) => {
    if (h.kept) {
      const { kept } = h;
      const slot = h.slot++;
      if (!(slot in kept)) kept[slot] = initial;
      return [kept[slot], (value: unknown) => { kept[slot] = value; }];
    }
    if (initial === true) return [h.loading, h.other];
    if (initial !== null) return [initial, h.other];
    // The view asks for its data first, then for its error.
    const value = h.data;
    h.data = h.error;
    h.error = null;
    return [value, h.publish];
  },
  useCallback: (fn: unknown) => fn,
  useContext: () => null,
  useEffect: (run: () => void | (() => void)) => {
    if (h.rendering) return;
    const cleanup = run();
    if (cleanup) h.cleanups.push(cleanup);
  },
}));
import { RANGES, type GlobalPoint, type RangeKey } from "@/lib/metrics-view";
import { MetricsView } from "./metrics-view";

const fetchMock = vi.fn((_url: string, init: RequestInit) =>
  new Promise<Response>((_resolve, reject) => {
    init.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
  }),
);

beforeEach(() => {
  vi.useFakeTimers();
  h.cleanups.length = 0;
  h.data = h.error = null;
  h.loading = true;
  h.search = "";
  h.publish.mockClear();
  h.other.mockClear();
  h.assign.mockClear();
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("document", Object.assign(new EventTarget(), { visibilityState: "visible" }));
  vi.stubGlobal("window", { location: { pathname: "/metrics", href: "http://test/metrics", assign: h.assign }, history: { replaceState: () => {} } });
});
afterEach(() => {
  h.cleanups.forEach((cleanup) => cleanup());
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("aborts a running poll when the range changes, so it cannot publish a stale result", async () => {
  fetchMock.mockResolvedValueOnce(Response.json(payload("1h", [])));
  MetricsView({ title: "접속 지표", initialRange: RANGES[0]!.key });
  await vi.advanceTimersByTimeAsync(0);
  h.publish.mockClear();
  await vi.advanceTimersByTimeAsync(30_000);
  expect(fetchMock).toHaveBeenCalledTimes(2);
  const poll = fetchMock.mock.calls[1]![1].signal!;
  expect(poll.aborted).toBe(false);

  h.cleanups.forEach((cleanup) => cleanup());
  await vi.advanceTimersByTimeAsync(0);
  expect(poll.aborted).toBe(true);
  expect(h.publish).not.toHaveBeenCalled();
});

it("starts no poll while a read is open, and polls again after its answer", async () => {
  let answer!: (response: Response) => void;
  fetchMock.mockImplementationOnce(() => new Promise<Response>((resolve) => { answer = resolve; }));
  MetricsView({ title: "접속 지표", initialRange: "1h" });
  await vi.advanceTimersByTimeAsync(60_000);
  // Coming back to the tab asks for a read as well.
  document.dispatchEvent(new Event("visibilitychange"));
  expect(fetchMock).toHaveBeenCalledTimes(1);

  answer(Response.json(payload("1h", [])));
  await vi.advanceTimersByTimeAsync(0);
  await vi.advanceTimersByTimeAsync(30_000);
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

it("ends a read without an answer after 15 seconds with the error, and polls again", async () => {
  // The mock never answers; it only ends when its signal is aborted, like a half open connection.
  MetricsView({ title: "접속 지표", initialRange: "1h" });
  await vi.advanceTimersByTimeAsync(14_999);
  expect(h.publish).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(fetchMock.mock.calls[0]![1].signal!.aborted).toBe(true);
  expect(h.publish.mock.calls).toEqual([["지표를 불러오지 못했습니다. 잠시 후 다시 시도하세요."]]);

  await vi.advanceTimersByTimeAsync(15_000);
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(fetchMock.mock.calls[1]![1].signal!.aborted).toBe(false);
});

it("ends a read whose answer stops halfway as well", async () => {
  fetchMock.mockImplementationOnce(async (_url, init) => new Response(new ReadableStream({
    start(body) {
      init.signal!.addEventListener("abort", () => body.error(new DOMException("aborted", "AbortError")));
    },
  })));
  MetricsView({ title: "접속 지표", initialRange: "1h" });
  await vi.advanceTimersByTimeAsync(15_000);
  expect(h.publish.mock.calls).toEqual([["지표를 불러오지 못했습니다. 잠시 후 다시 시도하세요."]]);
  await vi.advanceTimersByTimeAsync(15_000);
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

it("leaves no limit running after an answer", async () => {
  fetchMock.mockResolvedValueOnce(Response.json(payload("1h", [])));
  MetricsView({ title: "접속 지표", initialRange: "1h" });
  await vi.advanceTimersByTimeAsync(15_000);
  expect(fetchMock.mock.calls[0]![1].signal!.aborted).toBe(false);
  expect(h.publish).toHaveBeenCalledTimes(2);
});

it("polls again after a read that failed", async () => {
  fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  MetricsView({ title: "접속 지표", initialRange: "1h" });
  await vi.advanceTimersByTimeAsync(0);
  await vi.advanceTimersByTimeAsync(30_000);
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

/** The browser at an address, with the router not yet part of replaceState while the effects run. */
function open(search: string) {
  h.search = search;
  const location = {
    pathname: "/metrics", search,
    get href() { return `http://test${this.pathname}${this.search}`; },
  };
  const stored = new Map<string, string>();
  const replaceState = vi.fn((_data: unknown, _unused: string, url: string) => { location.search = new URL(url).search; });
  vi.stubGlobal("window", {
    location, history: { replaceState }, dispatchEvent: () => true,
    sessionStorage: {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => stored.set(key, value),
      removeItem: (key: string) => stored.delete(key),
    },
  });
  return { location, replaceState, stored };
}

it("writes the range into the address only after the effects, and stores the screen with it", async () => {
  const { location, replaceState, stored } = open("?tab=a");
  MetricsView({ title: "접속 지표", initialRange: "6h" });
  // The router takes part in replaceState only at the end of the effects of a new document.
  expect(replaceState).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(0);
  expect(location.search).toBe("?tab=a&range=6h");
  expect([...stored.values()].map((value) => JSON.parse(value))).toEqual([{ screen: "/metrics?tab=a&range=6h" }]);
});

it("leaves the address alone when the page was left first", async () => {
  const { replaceState } = open("");
  MetricsView({ title: "접속 지표", initialRange: "6h" });
  h.cleanups.splice(0).forEach((cleanup) => cleanup());
  await vi.advanceTimersByTimeAsync(0);
  expect(replaceState).not.toHaveBeenCalled();
});

it("leaves a different path alone before the old page's effects are cleaned up", async () => {
  const { location, replaceState, stored } = open("");
  MetricsView({ title: "접속 지표", initialRange: "6h" });
  location.pathname = "/logs";
  await vi.advanceTimersByTimeAsync(0);
  expect(replaceState).not.toHaveBeenCalled();
  expect(stored.size).toBe(0);
});

/** One mounted view that keeps its states from one draw to the next. */
function mounted(initialRange: RangeKey, dataPath?: string) {
  const kept: unknown[] = [];
  /** One pass of the view on its kept states; its effects run only when asked, as after a mount or a new range. */
  const pass = (effects: boolean) => {
    h.kept = kept;
    h.slot = 0;
    h.rendering = !effects;
    try {
      return MetricsView({ title: "접속 지표", initialRange, dataPath });
    } finally {
      h.kept = null;
      h.rendering = false;
    }
  };
  const draw = () => {
    const view = pass(false);
    h.rendering = true;
    try { return { view, html: renderToStaticMarkup(view) }; } finally { h.rendering = false; }
  };
  return { pass, draw };
}

/** The label that the range select shows. */
const shownRange = (html: string) => /aria-label="표시 범위"[^>]*><span[^>]*>([^<]*)</.exec(html)?.[1];

it("starts with the range of the address when Back or Forward brings the page data of the first load", async () => {
  const { location, stored } = open("?range=7d");
  const { pass, draw } = mounted("24h");

  // The very first draw, before any effect: the same as after choosing a range by hand.
  const first = draw();
  expect(shownRange(first.html)).toBe("최근 7일");
  expect(first.html).toContain('role="status" aria-label="불러오는 중"');

  pass(true);
  await vi.advanceTimersByTimeAsync(0);
  // One read, of that range only.
  expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(["/api/metrics?range=7d"]);
  expect(location.search).toBe("?range=7d");
  expect([...stored.values()].map((value) => JSON.parse(value))).toEqual([{ screen: "/metrics?range=7d" }]);

  // A range chosen by hand stays, although the address still names the one before.
  rangeChoice(first.view)("1h");
  expect(shownRange(draw().html)).toBe("최근 1시간");
  h.cleanups.splice(0).forEach((cleanup) => cleanup());
  pass(true);
  await vi.advanceTimersByTimeAsync(0);
  expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(["/api/metrics?range=7d", "/api/metrics?range=1h"]);
  expect(location.search).toBe("?range=1h");
});

it("draws the range of the address without a browser too, so the server and the first paint agree", () => {
  h.search = "?range=7d";
  vi.stubGlobal("window", undefined);
  h.rendering = true;
  try {
    expect(shownRange(renderToStaticMarkup(MetricsView({ title: "접속 지표", initialRange: "24h" })))).toBe("최근 7일");
  } finally {
    h.rendering = false;
  }
});

it.each(["", "?range=", "?range=2d", "?range=7D"])("keeps the range of the page data when the address has no valid one: %s", async (search) => {
  const { location } = open(search);
  MetricsView({ title: "접속 지표", initialRange: "24h" });
  await vi.advanceTimersByTimeAsync(0);
  expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(["/api/metrics?range=24h"]);
  expect(location.search).toBe("?range=24h");
});

const NODE_METRICS = "/api/nodes/node-1/metrics";
const SESSION_CHALLENGE = 'Session realm="nginx-web-ui"';

it.each([
  [401, JSON.stringify({ error: { code: "unauthorized", message: "노드 인증에 실패했습니다." } }), "노드 인증에 실패했습니다."],
  [502, JSON.stringify({ error: { code: "node_error", message: "노드에 연결하지 못했습니다." } }), "노드에 연결하지 못했습니다."],
  [503, '{"error":{"message":42}}', "지표를 불러오지 못했습니다. 잠시 후 다시 시도하세요."],
  [403, "<html>Forbidden</html>", "지표를 불러오지 못했습니다. 잠시 후 다시 시도하세요."],
] as const)("shows the polling error for status %i without navigating", async (status, body, message) => {
  fetchMock.mockResolvedValueOnce(Response.json({ range: RANGES[0]!.key }));
  fetchMock.mockResolvedValueOnce(new Response(body, {
    status,
    headers: status === 503 ? { "www-authenticate": SESSION_CHALLENGE } : undefined,
  }));
  MetricsView({ title: "접속 지표", initialRange: RANGES[0]!.key, dataPath: NODE_METRICS });
  await vi.advanceTimersByTimeAsync(0);
  h.publish.mockClear();

  await vi.advanceTimersByTimeAsync(30_000);
  expect(h.publish).toHaveBeenCalledExactlyOnceWith(message);
  expect(h.assign).not.toHaveBeenCalled();
});

it.each(["/api/metrics", NODE_METRICS])(
  "sends an expired gateway session to login when polling %s",
  async (dataPath) => {
    fetchMock.mockResolvedValueOnce(Response.json({ range: RANGES[0]!.key }));
    fetchMock.mockResolvedValueOnce(new Response(null, {
      status: 401,
      headers: { "www-authenticate": SESSION_CHALLENGE },
    }));
    MetricsView({ title: "접속 지표", initialRange: RANGES[0]!.key, dataPath });
    await vi.advanceTimersByTimeAsync(0);
    h.publish.mockClear();

    await vi.advanceTimersByTimeAsync(30_000);
    expect(fetchMock).toHaveBeenLastCalledWith(`${dataPath}?range=${RANGES[0]!.key}`, expect.any(Object));
    expect(h.assign).toHaveBeenCalledExactlyOnceWith("/login");
    expect(h.publish).not.toHaveBeenCalled();
  },
);

const SAMPLE_TIME = 1_800_000_000_000;
const payload = (range: RangeKey, global: GlobalPoint[]) => ({
  range,
  global,
  domains: {
    times: [SAMPLE_TIME],
    series: [{ host: "example.test", points: [15], total: 15 }],
    ranking: [{ host: "example.test", requests: 15, bytesSent: 0, s4xx: 0, s5xx: 0 }],
  },
  health: { lastSampleAt: null, parseRatio: null },
});

function renderMetrics(data: ReturnType<typeof payload> | null) {
  h.data = data;
  h.rendering = true;
  try {
    return renderToStaticMarkup(MetricsView({
      title: "접속 지표",
      initialRange: data?.range ?? "1y",
      dataPath: NODE_METRICS,
    }));
  } finally {
    h.rendering = false;
  }
}

function chartNames(html: string) {
  return Array.from(html.matchAll(/<svg[^>]* role="img" aria-label="([^"]*)"/g), (match) => match[1]);
}

/** The range select of the page head, unrendered. */
function rangeChoice(view: unknown) {
  return (view as ReactElement<{ children: ReactElement<{ actions: ReactElement<{ children: ReactElement<{ onChange: (range: string) => void }> }> }>[] }>)
    .props.children[0]!.props.actions.props.children.props.onChange;
}

it("drops the charts and the error of the old range at once when another range is chosen", () => {
  const choose = rangeChoice(MetricsView({ title: "접속 지표", initialRange: "6h" }));
  h.publish.mockClear();
  h.other.mockClear();

  choose("6h");
  expect(h.other).not.toHaveBeenCalled();
  expect(h.publish).not.toHaveBeenCalled();

  choose("1y");
  expect(h.other.mock.calls).toEqual([["1y"], [true]]);
  expect(h.publish.mock.calls).toEqual([[null], [null]]);
});

it("shows skeletons while a range is read and only the notice when that read fails", () => {
  const reading = renderMetrics(null);
  expect(reading).toContain('role="status" aria-label="불러오는 중"');
  expect(chartNames(reading)).toEqual([]);

  h.loading = false;
  h.error = "지표를 불러오지 못했습니다. 잠시 후 다시 시도하세요.";
  const failed = renderMetrics(null);
  expect(failed).toContain("지표를 불러오지 못했습니다. 잠시 후 다시 시도하세요.");
  expect(failed).not.toContain("불러오는 중");
  expect(chartNames(failed)).toEqual([]);
});

it("goes from drawn charts through a new range to a failed read without showing the old charts again", async () => {
  const { pass, draw } = mounted("1h", NODE_METRICS);

  fetchMock.mockResolvedValueOnce(Response.json(payload("1h", [
    { t: SAMPLE_TIME, active: 21, requestsPerSec: null, connectionsPerSec: null, droppedPerSec: null },
  ])));
  pass(true);
  await vi.advanceTimersByTimeAsync(0);
  const drawn = draw();
  expect(chartNames(drawn.html)[0]).toBe("활성 연결 추이. 마지막 21, 최고 21");

  rangeChoice(drawn.view)("6h");
  const reading = draw().html;
  expect(chartNames(reading)).toEqual([]);
  expect(reading).toContain('role="status" aria-label="불러오는 중"');

  h.cleanups.splice(0).forEach((cleanup) => cleanup());
  fetchMock.mockResolvedValueOnce(new Response("<html>Unavailable</html>", { status: 503 }));
  pass(true);
  expect(fetchMock).toHaveBeenLastCalledWith(`${NODE_METRICS}?range=6h`, expect.any(Object));
  await vi.advanceTimersByTimeAsync(0);
  const failed = draw().html;
  expect(failed).toContain("지표를 불러오지 못했습니다. 잠시 후 다시 시도하세요.");
  expect(failed).not.toContain("불러오는 중");
  expect(chartNames(failed)).toEqual([]);
});

it("names each metrics chart with its last finite value and peak", () => {
  const html = renderMetrics(payload("1h", [
    { t: SAMPLE_TIME, active: 21, requestsPerSec: 12.5, connectionsPerSec: 2.1, droppedPerSec: 0 },
    { t: SAMPLE_TIME + 60_000, active: null, requestsPerSec: null, connectionsPerSec: null, droppedPerSec: null },
    { t: SAMPLE_TIME + 180_000, active: 1_200, requestsPerSec: 3.2, connectionsPerSec: 0.8, droppedPerSec: 0 },
    { t: SAMPLE_TIME + 240_000, active: null, requestsPerSec: Infinity, connectionsPerSec: NaN, droppedPerSec: null },
  ]));

  expect(chartNames(html)).toEqual([
    "활성 연결 추이. 마지막 1.2k, 최고 1.2k",
    "초당 요청 및 연결 추이. 요청/초 마지막 3.20, 최고 12.5. 연결/초 마지막 0.80, 최고 2.10",
    "초당 드롭된 연결 추이. 드롭/초 마지막 0.00, 최고 0.00",
    "도메인별 요청 수 추이",
  ]);
  expect(html).toMatch(/<table[^>]* aria-label="도메인별 요청 수"/);
  expect(html).toContain("example.test");
});

it("says a rate below 0.01 with two significant digits, and 0.00 only for a real 0", () => {
  const drops = (last: number, peak: number) => chartNames(renderMetrics(payload("7d", [
    { t: SAMPLE_TIME, active: 21, requestsPerSec: 12.5, connectionsPerSec: 2.1, droppedPerSec: peak },
    { t: SAMPLE_TIME + 600_000, active: 21, requestsPerSec: 12.5, connectionsPerSec: 2.1, droppedPerSec: last },
  ])))[2];

  expect(drops(0, 1 / 600)).toBe("초당 드롭된 연결 추이. 드롭/초 마지막 0.00, 최고 0.0017");
  expect(drops(1 / 86_400, 0.005)).toBe("초당 드롭된 연결 추이. 드롭/초 마지막 0.000012, 최고 0.0050");
  expect(drops(0.01, 0.014)).toBe("초당 드롭된 연결 추이. 드롭/초 마지막 0.01, 최고 0.01");
});

it("omits a missing series from the name and keeps the empty charts", () => {
  const html = renderMetrics(payload("1h", [
    { t: SAMPLE_TIME, active: null, requestsPerSec: null, connectionsPerSec: 0, droppedPerSec: null },
  ]));

  expect(chartNames(html)).toEqual([
    "초당 요청 및 연결 추이. 연결/초 마지막 0.00, 최고 0.00",
    "도메인별 요청 수 추이",
  ]);
  expect(html).toContain("아직 표시할 데이터가 없습니다.");
  expect(html).not.toContain("아직 표본이 없습니다.");
  expect(html).not.toContain("아직 집계된 요청이 없습니다.");
});

it("puts the legend in the title row, so two charts side by side start at one height", () => {
  const html = renderMetrics(payload("1h", [
    { t: SAMPLE_TIME, active: 1, requestsPerSec: 35, connectionsPerSec: 2, droppedPerSec: 0 },
  ]));
  const above = (title: string) => html.split(`<h3>${title}</h3>`)[1]!.split(/<svg[^>]* role="img"/)[0]!;
  expect(above("초당 요청 / 연결")).toContain("요청/초");
  // The row closes after the legend, right before the plot.
  expect(above("초당 요청 / 연결")).toMatch(/<\/ul><\/div>$/);
  expect(above("활성 연결")).not.toContain("<ul");
});

/** The answer with this many domains; the API draws the first five and ranks them all. */
function withDomains(count: number) {
  const data = payload("1h", []);
  const hosts = Array.from({ length: count }, (_, i) => `d${i + 1}.example.test`);
  data.domains.series = hosts.slice(0, 5).map((host) => ({ host, points: [15], total: 15 }));
  data.domains.ranking = hosts.map((host) => ({ host, requests: 15, bytesSent: 0, s4xx: 0, s5xx: 0 }));
  return data;
}

it("says beside the title that only five domains are drawn, once there are more", () => {
  const heading = (count: number) =>
    renderMetrics(withDomains(count)).split("<h3>도메인별 요청 수</h3>")[1]!.split("<ul")[0]!.replace(/<[^>]*>/g, "");
  expect(heading(6)).toContain("요청이 많은 5개만 선으로 표시");
  expect(heading(5)).not.toContain("선으로 표시");
  expect(renderMetrics(withDomains(0))).not.toContain("선으로 표시");
});

it("says under the domain chart that its last bucket may still be counting, only where a line is drawn", () => {
  const note = "마지막 구간은 덜 집계됐을 수 있습니다.";
  const html = renderMetrics(withDomains(1));
  expect(html.split(note)).toHaveLength(2);
  // Between the plot of the domains and their table.
  expect(html.indexOf(note)).toBeGreaterThan(html.indexOf('aria-label="도메인별 요청 수 추이'));
  expect(html.indexOf(note)).toBeLessThan(html.indexOf("<table"));
  expect(renderMetrics(withDomains(0))).not.toContain(note);
});

it("names the dropped connections as a rate, also while the first read runs", () => {
  expect(renderMetrics(payload("1h", []))).toContain("<h3>초당 드롭된 연결</h3>");
  expect(renderMetrics(null)).toContain("<h3>초당 드롭된 연결</h3>");
});

/** The labels of the y axis of every chart on the page. */
const yAxes = (html: string) => html.split(/<svg[^>]* role="img"/).slice(1).map((chart) =>
  Array.from(chart.matchAll(/text-anchor="end" dominant-baseline="middle">([^<]*)</g), (match) => match[1]));

it("writes every label of one axis with the same number of decimals", () => {
  const html = renderMetrics(payload("1h", [
    { t: SAMPLE_TIME, active: 1, requestsPerSec: 35, connectionsPerSec: 2, droppedPerSec: 180 },
  ]));
  expect(yAxes(html).slice(0, 3)).toEqual([
    ["0.0", "0.5", "1.0"],
    ["0.0", "10.0", "20.0", "30.0", "40.0"],
    ["0", "50", "100", "150", "200"],
  ]);
});

it.each([
  [1_200, ["0.0k", "0.5k", "1.0k", "1.5k"]],
  [1_700_000, ["0.0M", "0.5M", "1.0M", "1.5M", "2.0M"]],
  // The axis ends at 1,000, above the peak.
  [999, ["0.0k", "0.5k", "1.0k"]],
  // An axis that ends below 1,000 keeps whole numbers.
  [799, ["0", "200", "400", "600", "800"]],
])("writes every label of one axis in the unit of the largest: %s", (active, labels) => {
  const html = renderMetrics(payload("1h", [
    { t: SAMPLE_TIME, active, requestsPerSec: 1, connectionsPerSec: 1, droppedPerSec: 0 },
  ]));
  const axis = html.split(/<svg[^>]* role="img"/)[1]!;
  expect(Array.from(axis.matchAll(/text-anchor="end" dominant-baseline="middle">([^<]*)</g), (match) => match[1])).toEqual(labels);
});

it("tells the ticks of a very small rate apart", () => {
  // One dropped connection in a bucket of 5220 seconds.
  const html = renderMetrics(payload("30d", [
    { t: SAMPLE_TIME, active: 1, requestsPerSec: 35, connectionsPerSec: 2, droppedPerSec: 1 / 5220 },
  ]));
  expect(yAxes(html)[2]).toEqual(["0.00000", "0.00005", "0.00010", "0.00015", "0.00020"]);
});

it("gives the axes of both rate charts no more decimals than their step needs", () => {
  // The values themselves are said with two significant digits, which would make the top label 「0.0040」.
  const html = renderMetrics(payload("30d", [
    { t: SAMPLE_TIME, active: 1, requestsPerSec: 1 / 300, connectionsPerSec: 0, droppedPerSec: 1 / 300 },
  ]));
  const labels = ["0.000", "0.001", "0.002", "0.003", "0.004"];
  expect(yAxes(html).slice(1, 3)).toEqual([labels, labels]);
});

it.each([
  [79, ["0", "20", "40", "60", "80"]],
  [81, ["0", "50", "100"]],
  [40, ["0", "20", "40"]],
  // One above a tick is above it.
  [100_001, ["0.0k", "50.0k", "100.0k", "150.0k"]],
  [0, ["0.0", "0.5", "1.0"]],
])("ends the axis on a number at or above the peak: %s", (active, labels) => {
  const html = renderMetrics(payload("1h", [
    { t: SAMPLE_TIME, active, requestsPerSec: 1, connectionsPerSec: 1, droppedPerSec: 0 },
  ]));
  expect(yAxes(html)[0]).toEqual(labels);
});

it("renders the latest range and poll values in the chart names", async () => {
  const sample = { t: SAMPLE_TIME, active: 21, requestsPerSec: null, connectionsPerSec: null, droppedPerSec: null };
  expect(chartNames(renderMetrics(payload("1h", [sample])))[0]).toBe("활성 연결 추이. 마지막 21, 최고 21");
  fetchMock.mockResolvedValueOnce(Response.json(payload("6h", [{ ...sample, active: 9 }])));
  MetricsView({ title: "접속 지표", initialRange: "6h", dataPath: NODE_METRICS });
  await vi.advanceTimersByTimeAsync(0);
  expect(fetchMock).toHaveBeenCalledWith(`${NODE_METRICS}?range=6h`, expect.any(Object));
  const rangeData = h.publish.mock.calls.at(-2)?.[0];
  expect(chartNames(renderMetrics(rangeData))[0]).toBe("활성 연결 추이. 마지막 9, 최고 9");

  fetchMock.mockResolvedValueOnce(Response.json(payload("6h", [{ ...sample, active: 4 }])));
  await vi.advanceTimersByTimeAsync(30_000);
  const pollData = h.publish.mock.calls.at(-2)?.[0];
  expect(chartNames(renderMetrics(pollData))[0]).toBe("활성 연결 추이. 마지막 4, 최고 4");
});
