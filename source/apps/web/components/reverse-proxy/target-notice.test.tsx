import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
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
  expect(html).toContain("이 경로는 적용에서 빠질 수 있습니다.");
  expect(html).toContain("location /one");
  expect(html).toContain("location /two → Upstream pool");
  expect(html.match(/이름 1개는 확인하지 않았습니다/g)).toHaveLength(1);
  expect(html).not.toContain("일부 경로는 아직 확인하지 않았습니다");
});

it("shows an info notice when only unchecked names exist and nothing for older nodes", () => {
  expect(renderToStaticMarkup(<TargetNotice resource="server" data={{ uncheckedTargetCount: 2 }} />))
    .toContain("일부 경로는 아직 확인하지 않았습니다");
  expect(renderToStaticMarkup(<TargetNotice resource="server" data={{}} />)).toBe("");
});
