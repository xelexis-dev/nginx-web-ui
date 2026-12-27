import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { components } from "@repo/contracts";

const hooks = vi.hoisted(() => ({
  values: [] as unknown[],
  index: 0,
  effects: [] as (() => () => void)[],
}));
vi.mock("react", async (original) => ({
  ...await original<typeof import("react")>(),
  useState: (initial: unknown) => {
    const index = hooks.index++;
    if (!(index in hooks.values)) hooks.values[index] = initial;
    return [hooks.values[index], (value: unknown) => { hooks.values[index] = value; }];
  },
  useEffect: (effect: () => () => void) => { hooks.effects.push(effect); },
  useId: () => "recent",
}));

import { RecentClientsPanel, type RecentClientsProps } from "./recent-clients";
type Sample = components["schemas"]["RecentClients"];
const props: RecentClientsProps = {
  path: "/nodes/n/reverse-proxy/s/recent-clients",
  stale: false,
  mode: "whitelist",
  entries: ["203.0.113.0/24"],
};
const available: Extract<Sample, { status: "available" }> = {
  status: "available",
  basis: { name: "example.test", ports: [80, 443] },
  savedBasis: { name: "saved.test", ports: [9090] },
  clients: [{
    address: "100.64.1.1", requests: 97, lastSeen: "2026-11-28T06:01:00Z",
    statuses: { "1xx": 0, "2xx": 97, "3xx": 0, "4xx": 0, "5xx": 0 },
    private: true, peers: ["192.0.2.50"],
  }],
  coverage: {
    from: "2026-11-27T00:00:00Z", to: "2026-11-28T07:00:00Z",
    linesScanned: 103, bytesScanned: 1024 * 1024, matchedLines: 97,
    truncated: true, attribution: "host",
  },
  droppedRequests: 0,
};

function render(override: Partial<RecentClientsProps> = {}) {
  hooks.index = 0;
  hooks.effects.length = 0;
  return renderToStaticMarkup(RecentClientsPanel({ ...props, ...override }));
}
function setSample(sample: Sample) {
  hooks.values[1] = { request: `${props.path}:0`, data: sample };
}
beforeEach(() => { hooks.values.length = 0; });
afterEach(() => vi.unstubAllGlobals());

it("loads the current resource on mount and aborts on unmount", async () => {
  const fetch = vi.fn(async () => ({ ok: true, json: async () => available }));
  vi.stubGlobal("fetch", fetch);
  expect(render()).toContain("최근 접속 기록을 읽는 중");
  const cancel = hooks.effects[0]!();
  const signal = (fetch.mock.calls[0] as unknown as [string, { signal: AbortSignal }])[1].signal;
  expect(fetch).toHaveBeenCalledWith(
    `/api/ui/v1/views?${new URLSearchParams({ path: props.path })}`,
    { cache: "no-store", signal },
  );
  await vi.waitFor(() => expect(render()).toContain("example.test:443"));
  cancel();
  expect(signal.aborted).toBe(true);
});

it("shows the applied name, sampled clients and blocked addresses", () => {
  setSample(available);
  const html = render();
  for (const text of [
    "대략", "100.64.1.1",
    "사설 주소", "목록에서 막힘", "직접 연결한 주소", "192.0.2.50",
    "이 목록으로 막히는 최근 주소 1곳",
  ]) expect(html).toContain(text);
  const stale = render({ stale: true });
  expect(stale).toContain("바꾸기 전 기준");
  expect(stale).toContain("100.64.1.1");
  expect(stale).not.toContain("목록에서 막힘");
});

it("shows an explicit empty sample without an empty peer column", () => {
  setSample({ ...available, clients: [] });
  const html = render();
  expect(html).toContain("이 기간에 들어온 요청이 없습니다.");
  expect(html).not.toContain("직접 연결한 주소");
});

it.each([
  ["ambiguous", "이 서버의 접속만 골라낼 수 없습니다."],
  ["no_log", "접속 기록 파일이 없습니다"],
  ["unreadable", "접속 기록을 읽을 수 없습니다"],
  ["node_too_old", "이 노드는 2.2.1입니다"],
  ["not_found", "이 서버를 노드에서 찾을 수 없습니다"],
  ["busy", "다른 조회가 진행 중입니다. 잠시 뒤 새로고침하세요."],
] as const)("identifies unavailable state %s", (reason, text) => {
  setSample({ status: "unavailable", basis: null, savedBasis: null, nodeVersion: "2.2.1", reason });
  const html = render();
  expect(html).toContain(text);
  // The busy sentence names the button too, so the button is looked for by its end tag.
  expect(html).toContain("새로고침</button>");
});
