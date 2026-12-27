import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { GatewayView } from "@repo/contracts";
import { ConnectedGateways } from "./connected-gateways";

vi.mock("@/lib/use-api-action", () => ({ useApiAction: () => vi.fn() }));

const row: GatewayView = {
  id: "gateway",
  name: "이전 게이트웨이",
  role: "viewer",
  createdAt: "2026-01-01T00:00:00Z",
  lastUsedAt: null,
  lastUsedIp: null,
  revokedAt: null,
};
const label = "이전 연결 · 발급자 확인 필요";
const notice =
  "관리자와 연결되지 않은 이전 연결입니다. 필요하지 않으면 연결을 끊으세요.";
const render = (extra: Record<string, unknown> = {}) =>
  renderToStaticMarkup(<ConnectedGateways rows={[{ ...row, ...extra }]} />);

describe("legacy gateway issuer reporting", () => {
  it("warns on an active orphan and keeps the explicit revoke action", () => {
    const html = render({ legacyOrphaned: true });
    expect(html).toContain(notice);
    expect(html).toMatch(/data-tone="warning"[^>]*role="status"/);
    expect(html).toMatch(
      new RegExp('data-tone="warning"[^>]*>(?:<span[^>]*></span>)?' + label),
    );
    expect(html).toMatch(/data-tone="success"[^>]*><span[^>]*><\/span>연결됨<\/span>/);
    expect(html).toMatch(/<button type="button"[^>]*>연결 끊기<\/button>/);
    expect(html).not.toContain("<form");
  });
  it("marks historical revoked orphans neutrally without an active warning or revoke action", () => {
    const html = render({
      legacyOrphaned: true,
      revokedAt: "2026-02-01T00:00:00Z",
    });
    expect(html).toMatch(
      new RegExp('data-tone="neutral"[^>]*>(?:<span[^>]*></span>)?' + label),
    );
    expect(html).toMatch(/data-tone="neutral"[^>]*><span[^>]*><\/span>연결 끊김<\/span> \(<time/);
    expect(html).not.toContain("해지됨");
    expect(html).not.toContain(notice);
    // Historical rows offer no revoke action.
    expect(html.split("<tbody>")[1]).not.toContain("<button");
    expect(html.split("<tbody>")[1]).not.toContain("연결 끊기");
  });
  it.each([false, undefined, null, "true", 1, {}])(
    "does not infer orphan status from %j",
    (legacyOrphaned) => {
      const html = render({ legacyOrphaned });
      expect(html).not.toContain(label);
      expect(html).not.toContain(notice);
      expect(html).toContain("연결 끊기");
    },
  );
  it("tags the role and names the way back like the disconnect dialog", () => {
    const html = render();
    expect(html).toMatch(/data-label="권한"[^>]*><span[^>]*data-tag=""[^>]*>viewer<\/span>/);
    expect(html).toContain("연결을 끊으면 게이트웨이에서 이 서버를 다시 연결해야 합니다.");
  });
  it("puts the result slot under the table, outside every row", () => {
    const html = render();
    expect(html).toMatch(/<\/table><\/div><div id="connected-gateways-result"[^>]*><\/div>/);
  });
  it("keeps the empty state", () => {
    expect(renderToStaticMarkup(<ConnectedGateways rows={[]} />)).toContain(
      "연결된 게이트웨이가 없습니다.",
    );
  });
});
