import { beforeEach, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ResultNotice as Notice } from "@/lib/result-notice";

const mocks = vi.hoisted(() => ({ pathname: "/", notice: null as unknown, asked: [] as string[] }));
vi.mock("next/navigation", () => ({ usePathname: () => mocks.pathname }));
vi.mock("@/lib/result-notice", () => ({
  useResultNotice: (pathname: string) => { mocks.asked.push(pathname); return mocks.notice; },
}));
import { ResultNotice } from "./result-notice";
import { ServerDetail, type ServerDetailVM } from "./reverse-proxy/server-detail";
import { PendingListView } from "@/app/admin/pending/pending-list";

const CONVERTED = "저장했습니다 — 이 서버를 경로별 형식으로 전환했습니다. nginx 설정은 같습니다. 「설정 적용」으로 nginx에 반영하세요.";
const CONVERTED_WITH_CHANGES = "저장했습니다 — 이 서버를 경로별 형식으로 전환했습니다. 「설정 적용」으로 nginx에 반영하세요.";
beforeEach(() => { mocks.pathname = "/"; mocks.notice = null; mocks.asked.length = 0; });

it.each([
  [{ kind: "server-converted", unchanged: true }, CONVERTED],
  [{ kind: "server-converted", unchanged: false }, CONVERTED_WITH_CHANGES],
  [{ kind: "user-approved", name: "이현우", role: "editor" }, "이현우 사용자를 editor 역할로 승인했습니다."],
  [{ kind: "user-rejected", name: "park@example.test" }, "park@example.test 사용자를 거절했습니다. 「사용자」 목록에 「비활성」으로 남습니다."],
  [{ kind: "user-approved", name: "(이름 없음)", role: "editor" }, "(이름 없음) 사용자를 editor 역할로 승인했습니다."],
  [{ kind: "user-already-handled" }, "다른 관리자가 이미 처리한 사용자입니다. 「사용자」 목록에서 상태를 확인하세요."],
] as [Notice, string][])("tells the approved sentence once as a status: %j", (notice, sentence) => {
  mocks.pathname = "/admin/pending";
  mocks.notice = notice;
  const html = renderToStaticMarkup(<ResultNotice />);
  expect(html).toContain(sentence);
  expect(html).toContain(`data-tone="${notice.kind === "user-already-handled" ? "info" : "success"}"`);
  expect(html.match(/role="status"/g)).toHaveLength(1);
  expect(mocks.asked).toEqual(["/admin/pending"]);
});

const data: ServerDetailVM = {
  id: "s", serverName: "app.test", listen: 80, enabled: true, config: { proxyPass: "http://origin.test" },
  upstreamId: null, certificateId: null, upstreams: [], cert: null, selfProxyNotice: false,
  preview: { config: "# preview", error: null },
};
it.each([
  ["/reverse-proxy", "this-instance"],
  ["/nodes/n/reverse-proxy", "remote-node"],
] as const)("puts the result between the header and the conditions of the server at %s", (basePath, configOrigin) => {
  const render = () => renderToStaticMarkup(
    <ServerDetail data={data} basePath={basePath} write={null} configOrigin={configOrigin} skippedReason="적용에서 빠진 이유" />,
  );
  expect(render()).not.toContain(CONVERTED);
  mocks.notice = { kind: "server-converted", unchanged: true };
  const html = render();
  expect(html.indexOf("</h1>")).toBeLessThan(html.indexOf(CONVERTED));
  expect(html.indexOf(CONVERTED)).toBeLessThan(html.indexOf("적용에서 빠진 이유"));
});

it("keeps the result of the last row above an empty queue", () => {
  const render = () => renderToStaticMarkup(
    <PendingListView pending={[]} approvalForm={() => null} rejectionForm={() => null} />,
  );
  expect(render()).not.toContain("사용자를 거절했습니다.");
  mocks.notice = { kind: "user-rejected", name: "박서연" };
  const html = render();
  expect(html.indexOf("</h1>")).toBeLessThan(html.indexOf("박서연 사용자를 거절했습니다."));
  expect(html.indexOf("박서연 사용자를 거절했습니다.")).toBeLessThan(html.indexOf("<table"));
});
