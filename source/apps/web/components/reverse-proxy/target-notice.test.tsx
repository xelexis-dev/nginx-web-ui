import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { ServerDetail } from "./server-detail";
import { StreamDetail } from "../streams/stream-detail";
import { TargetNotice } from "./target-notice";

it("lists every use of an unresolved name and announces unchecked names once", () => {
  const html = renderToStaticMarkup(<TargetNotice resource="server" data={{
    unresolvedTargets: [
      { host: "fixture.test", port: 8000, where: "location /one" },
      { host: "fixture.test", port: 8000, where: "location /two → Upstream pool" },
    ],
    uncheckedTargetCount: 1,
    uncheckedTargetPaths: ["location /elsewhere"],
    selfProxyUncheckedPaths: ["/elsewhere"],
  }} />);
  expect(html).toContain("지금 주소를 찾지 못한 대상 이름 1개");
  expect(html).toContain("<code>fixture.test:8000</code>");
  expect(html).toContain("<p>이대로 적용하면 이 서버 전체가 적용에서 제외되거나, 전에 적용한 설정이 그대로 남을 수 있습니다.</p>");
  expect(html).not.toContain("다음 이름의 주소를 찾지 못했습니다.");
  expect(html).toContain("location /one");
  expect(html).toContain("location /two → Upstream pool");
  expect(html.match(/이름 1개를 확인하지 않았습니다/g)).toHaveLength(1);
  expect(html).not.toContain("일부 경로는 아직 확인하지 않았습니다");
});

it("shows an info notice when only unchecked names exist and nothing for older nodes", () => {
  const html = renderToStaticMarkup(<TargetNotice resource="server" data={{ uncheckedTargetCount: 2, uncheckedTargetPaths: ["/a", "/b"] }} />);
  expect(html).toContain("일부 경로는 아직 확인하지 않았습니다");
  expect(html).toContain("<li><code>/a</code></li><li><code>/b</code></li>");
  expect(renderToStaticMarkup(<TargetNotice resource="server" data={{}} />)).toBe("");
});

it.each([
  ["server", "대상의 주소를 찾지 못하면 이 서버 전체가 적용에서 제외되거나, 전에 적용한 설정이 그대로 남을 수 있습니다.", "이대로 적용하면 이 서버 전체가 적용에서 제외되거나, 전에 적용한 설정이 그대로 남을 수 있습니다."],
  ["upstream", "주소를 찾지 못하면 이 Upstream을 쓰는 서버가 적용에서 제외되거나, 전에 적용한 설정이 그대로 남을 수 있습니다.", "이대로 적용하면 이 Upstream을 쓰는 서버가 적용에서 제외되거나, 전에 적용한 설정이 그대로 남을 수 있습니다."],
  ["stream", "주소를 찾지 못하면 이 Stream이 적용에서 제외되거나, 전에 적용한 설정이 그대로 남을 수 있습니다.", "이대로 적용하면 이 Stream이 적용에서 제외되거나, 전에 적용한 설정이 그대로 남을 수 있습니다."],
] as const)("says what follows from an unchecked and from an unresolved name of a %s", (resource, unchecked, unresolved) => {
  expect(renderToStaticMarkup(<TargetNotice resource={resource} data={{ uncheckedTargetPaths: ["/api"] }} />)).toContain(`<p>${unchecked}</p>`);
  expect(renderToStaticMarkup(<TargetNotice resource={resource} data={{ unresolvedTargets: [{ host: "app.test", port: 80, where: "/api" }] }} />)).toContain(`<p>${unresolved}</p>`);
});

const action = { id: "fixture", args: [] };
const details = {
  server: (enabled: boolean, names: object) => <ServerDetail basePath="/reverse-proxy" write={null} configOrigin="this-instance" data={{
    id: "s", serverName: "app.test", listen: 80, enabled, config: { proxyPass: "http://origin.test" }, upstreamId: null, certificateId: null, upstreams: [], cert: null, selfProxyNotice: false, ...names,
  }} />,
  stream: (enabled: boolean, names: object) => <StreamDetail basePath="/stream" canWrite={false} toggleAction={action} deleteAction={action} data={{
    id: "s", listen: 15432, protocol: "tcp", proxyPass: "db.test:5432", enabled, ...names,
  }} />,
};
it.each(["server", "stream"] as const)("keeps the title and the names on a %s that is switched off, without what an apply would do", (resource) => {
  const unresolved = { unresolvedTargets: [{ host: "db.test", port: 5432, where: "proxy_pass" }] };
  const on = renderToStaticMarkup(details[resource](true, unresolved));
  const off = renderToStaticMarkup(details[resource](false, unresolved));
  for (const html of [on, off]) {
    expect(html).toContain("지금 주소를 찾지 못한 대상 이름 1개");
    expect(html).toContain("<code>db.test:5432</code>");
    expect(html).toContain("「실행 중에 이름 확인」으로 바꾸세요.");
  }
  expect(on).toContain("전에 적용한 설정이 그대로 남을 수 있습니다.");
  expect(off).not.toContain("이대로 적용하면");
  expect(off).not.toContain("적용에서 제외되거나");

  // The API never sends the count without the paths.
  const unchecked = { uncheckedTargetCount: 1, uncheckedTargetPaths: ["proxy_pass"] };
  const uncheckedOn = renderToStaticMarkup(details[resource](true, unchecked));
  const uncheckedOff = renderToStaticMarkup(details[resource](false, unchecked));
  for (const html of [uncheckedOn, uncheckedOff]) {
    expect(html).toContain("아직 확인하지 않았습니다");
    expect(html).toContain("<li><code>proxy_pass</code></li>");
  }
  expect(uncheckedOn).toContain("주소를 찾지 못하면");
  expect(uncheckedOff).not.toContain("주소를 찾지 못하면");
});
