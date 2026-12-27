import { beforeEach, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { NodeResult } from "@/lib/node-result";

const mock = vi.hoisted(() => ({
  result: null as NodeResult<{ output: string }> | null,
  pending: false,
  action: vi.fn(),
}));
vi.mock("react", async original => ({
  ...(await original<typeof import("react")>()),
  useActionState: () => [mock.result, () => undefined, mock.pending],
}));
vi.mock("@/lib/use-api-action", () => ({ useApiAction: mock.action }));
import { NodeRollbackButton } from "./rollback-button";

const props = { nodeId: "n1", nodeName: "노드 A", snapshotId: "s2",
  iso: "2026-09-28T04:20:00Z", retryHref: "/nodes/n1/history/s2", listHref: "/nodes/n1/history" };
const render = () => renderToStaticMarkup(<NodeRollbackButton {...props} />);
beforeEach(() => { mock.result = null; mock.pending = false; mock.action.mockClear(); });

it("binds rollback to the selected node and snapshot", () => {
  const html = render();
  expect(mock.action).toHaveBeenCalledWith({ id: "node.rollbackNodeSnapshot", args: ["n1", "s2"] });
  expect(html).toContain('type="submit"');
  expect(html).toContain("이 스냅샷으로 롤백");
  expect(html).not.toContain("노드에서 열기");
});
it("disables the rollback submission while pending", () => {
  mock.pending = true;
  expect(render()).toMatch(/<button[^>]*disabled=""[^>]*>[\s\S]*?롤백 중/);
});
it("keeps successful output below the controls", () => {
  mock.result = { ok: true, value: { output: "syntax is ok" }, nodeVersion: "1.19.6" };
  const html = render();
  expect(html).toContain('role="status"');
  expect(html).toContain("syntax is ok");
  expect(html.indexOf('role="status"')).toBeGreaterThan(html.indexOf("</form>"));
});
it("keeps the node error and retry destination", () => {
  mock.result = { ok: false, kind: "node_error", message: "노드 응답 실패", nodeVersion: null };
  const html = render();
  expect(html).toContain("노드에서 오류가 발생했습니다");
  expect(html).toContain('href="/nodes/n1/history/s2"');
});

it.each(["요청 시간이 초과되었습니다", "API 서버에 요청을 전달하지 못했습니다"])("renders a kind-less transport failure: %s", error => {
  mock.result = {ok:false,error} as unknown as NodeResult<{output:string}>;
  const html=render();
  expect(html).toContain("노드에서 오류가 발생했습니다");
  expect(html).toContain('href="/nodes/n1/history/s2"');
});

it.each([
  ["the answer of the node got lost", { ok: false, kind: "unreachable", message: "노드 요청 시간이 초과되었습니다.", nodeVersion: null }],
  ["the node does not know the end", { ok: false, kind: "node_error", message: "fixture", nodeVersion: "2.4.0", outcome: "unconfirmed" }],
  ["the browser got no answer", { ok: false, error: "fixture", timedOut: true }],
])("says that the end of a rollback is unknown when %s", (_, result) => {
  mock.result = result as unknown as NodeResult<{ output: string }>;
  const html = render();
  expect(html).toContain("롤백 결과를 확인할 수 없습니다");
  expect(html).toContain("노드에서 이미 처리됐을 수 있습니다. 적용 기록에서 결과를 먼저 확인하세요.");
  expect(html).toContain('href="/nodes/n1/history"');
  expect(html).not.toContain("다시 시도");
});
it("does not call a rollback uncertain that never left", () => {
  mock.result = { ok: false, kind: "unreachable", message: "노드 요청 시간이 초과되었습니다.", nodeVersion: null, outcome: "not_sent" } as NodeResult<{ output: string }>;
  const html = render();
  expect(html).toContain("노드에 연결할 수 없습니다");
  expect(html).not.toContain("이미 처리됐을 수 있습니다");
});

const TIME_OVER = "30초 안에 적용 준비를 마치지 못했습니다. nginx 설정은 그대로입니다.\n주소 확인이 오래 걸린 이름: api.example.com\nDNS 응답을 확인한 뒤 다시 시도하세요.";
it("says that a rollback which ran out of time on the node changed nothing", () => {
  mock.result = { ok: false, kind: "conflict", message: TIME_OVER, nodeVersion: "2.4.0", outcome: "not_started" } as NodeResult<{ output: string }>;
  const html = render();
  expect(html).toMatch(/data-tone="error"[^>]*role="alert"/);
  expect(html).toContain("롤백 실패 — 이전 설정을 유지합니다.");
  expect(html).toContain(TIME_OVER);
  expect(html).not.toContain('href="/nodes/n1/history/s2"');
});
it("keeps the card for a rollback that waited behind another apply", () => {
  mock.result = { ok: false, kind: "conflict", message: "설정 적용 대기가 30초를 넘었습니다. 잠시 후 다시 시도하세요.", nodeVersion: "2.4.0" };
  const html = render();
  expect(html).toContain("설정 적용 대기가 30초를 넘었습니다.");
  expect(html).not.toContain("이전 설정을 유지합니다");
});

it("sends a deleted snapshot back to the list", () => {
  mock.result = { ok: false, kind: "not_found", message: "snapshot missing", nodeVersion: null };
  const html = render();
  expect(html).toContain("그 스냅샷을 노드에서 찾을 수 없습니다");
  expect(html).toContain('href="/nodes/n1/history"');
});

it.each([undefined, null, 0, 3])("uses the pending count %s to show the rollback warning", (count) => {
  const html = renderToStaticMarkup(<NodeRollbackButton {...props} pendingCount={count} />);
  expect(html).toContain("현재 설정을 이 스냅샷으로 덮어씁니다.");
  expect(html.includes("마지막으로 적용에 성공한 뒤 저장한 변경은 사라집니다.")).toBe(count !== 0);
});
