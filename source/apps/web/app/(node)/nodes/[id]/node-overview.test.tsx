import {expect, it} from "vitest";
import {renderToStaticMarkup} from "react-dom/server";
import {NodeOverview, type NodeOverviewView} from "./node-overview";

it.each([0,2])("unconfirmed node status uses a recovery-safe explanation with %s changes", (count) => {
  const result: NodeOverviewView = {ok: true, node: {id: "n1", name: "Test node", baseUrl: "https://node.example", tokenRole: "admin", allowInsecureTls: false, instanceId: "node1", gatewayName: null, createdByUserId: null, createdAt: "2026-10-25T00:00:00Z", lastSeenAt: null, lastStatus: null, lastVersion: null, lastError: null}, canManage: false,
    data: {semver: "2.0.0", counts: {servers: 0, streams: 0, upstreams: 0}, certificates: {total: 0, expiringSoon: 0}, pending: {count, hasBaseline: false}, nginx: {configOk: true, output: "ok"}}};
  const html = renderToStaticMarkup(<NodeOverview id="n1" result={result} />);
  expect(html).toContain("적용 상태 확인 필요");
  // C-15: the remedy is the value's own qualifier line, without an em dash.
  expect(html).toMatch(/<dd>적용 상태 확인 필요<span class="[^"]*valueQualifier[^"]*">동작 중인 설정을 확인하지 못했습니다\. 다시 적용하세요\.<\/span><\/dd>/);
  expect(html).not.toContain("한 번도");
});

it("shows a passing nginx check as a Facts value and only a failed one as an alert Banner (C-07, C-18)", () => {
  for (const configOk of [false, true]) {
    const result: NodeOverviewView = {ok: true, node: {id: "n1", name: "Test node", baseUrl: "https://node.example", tokenRole: "admin", allowInsecureTls: false, instanceId: "node1", gatewayName: null, createdByUserId: null, createdAt: "2026-10-25T00:00:00Z", lastSeenAt: null, lastStatus: null, lastVersion: null, lastError: null}, canManage: false,
      data: {semver: "2.0.0", counts: {servers: 0, streams: 0, upstreams: 0}, certificates: {total: 0, expiringSoon: 0}, pending: {count: 0, hasBaseline: true}, nginx: {configOk, output: "nginx -t output"}}};
    const html = renderToStaticMarkup(<NodeOverview id="n1" result={result} />);
    expect(html).toMatch(new RegExp(`<dt>nginx 설정</dt><dd><span[^>]*data-tone="${configOk ? "success" : "error"}"[^>]*>.*?${configOk ? "유효" : "오류"}</span></dd>`));
    if (configOk) {
      expect(html).not.toContain('role="alert"');
      expect(html).not.toContain("nginx -t output");
    } else {
      expect(html).toMatch(/data-tone="error"[^>]*role="alert"/);
      expect(html).toContain("nginx -t output");
    }
  }
});

it("shows the token role as a RoleBadge and the registered gateway name as facts (C-16)", () => {
  const node = {id: "n1", name: "Test node", baseUrl: "https://node.example", tokenRole: "editor", allowInsecureTls: false, instanceId: "node1", gatewayName: null, createdByUserId: null, createdAt: "2026-10-25T00:00:00Z", lastSeenAt: null, lastStatus: null, lastVersion: null, lastError: null} as const;
  const data = {semver: "2.0.0", counts: {servers: 0, streams: 0, upstreams: 0}, certificates: {total: 0, expiringSoon: 0}, pending: {count: 0, hasBaseline: true}, nginx: {configOk: true, output: "ok"}};
  const html = (gatewayName: string | null) => renderToStaticMarkup(<NodeOverview id="n1" result={{ok: true, node: {...node, gatewayName}, canManage: false, data}} />);
  expect(html(null)).toMatch(/<dt>토큰 등급<\/dt><dd><span[^>]*data-tone="neutral"[^>]*>editor<\/span><\/dd>/);
  expect(html(null)).toContain("<dt>이 게이트웨이의 이름</dt><dd>알 수 없음</dd>");
  expect(html("nginx.example.com")).toContain("<dt>이 게이트웨이의 이름</dt><dd>nginx.example.com</dd>");
});
