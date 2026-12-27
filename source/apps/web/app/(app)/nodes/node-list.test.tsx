import { expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { NodeView } from "@/lib/node-page";
import { NodeList } from "./node-list";
import NodesPage from "./page";
const reads = vi.hoisted(() => ({ view: vi.fn(), session: vi.fn() }));
vi.mock("@/lib/api-page", () => ({ readPageView: reads.view }));
vi.mock("@/lib/api-client", () => ({ readSession: reads.session }));
vi.mock("@/lib/use-api-action", () => ({
  useApiAction: () => async () => ({ ok: false }),
}));
const node: NodeView = {
  id: "n1",
  name: "Node",
  baseUrl: "https://node.example.test",
  tokenRole: "admin",
  allowInsecureTls: false,
  instanceId: "instance",
  gatewayName: null,
  createdByUserId: null,
  createdAt: "2026-10-01T00:00:00Z",
  lastSeenAt: null,
  lastStatus: null,
  lastVersion: null,
  lastError: null,
};
it("renders one comfortable table with the original node destination and last-observation distinction", () => {
  const html = renderToStaticMarkup(
    <NodeList
      nodes={[node, { ...node, id: "n2", lastStatus: "unreachable" }]}
      canWrite={false}
      showAddress
      unpairWarningText={null}
    />,
  );
  expect(html.match(/<table\b/g)).toHaveLength(1);
  expect(html).toContain('data-density="comfortable"');
  expect(html).toContain('data-narrow="stacked"');
  expect(html).toContain('data-label="상태"');
  expect(html).toContain('href="/nodes/n1"');
  expect(html).toMatch(/data-label="마지막 확인"[^>]*>—<\/td>/);
  expect(html).not.toContain("아직 확인되지 않았습니다.");
  expect(html).toContain("응답한 적 없음");
  expect(html).not.toContain('href="/nodes/new"');
  expect(html).not.toContain("상태 새로고침");
});
it("retains the empty copy and admin connect/refresh actions", () => {
  const html = renderToStaticMarkup(
    <NodeList nodes={[]} canWrite showAddress unpairWarningText="토큰 해지 실패" />,
  );
  expect(html).toMatch(
    /<td[^>]*colSpan="4"[^>]*><div[^>]*><p[^>]*>연결된 노드가 없습니다\./,
  );
  expect(html).toContain('href="/nodes/new"');
  expect(html).toContain("상태 새로고침");
  expect(html).toContain("토큰 해지 실패");
});
it("puts the version after the status tag as a qualifier and the last answer in one value element", () => {
  const html = renderToStaticMarkup(
    <NodeList
      nodes={[{ ...node, lastStatus: "ok", lastVersion: "2.3.1", lastSeenAt: new Date(Date.now() - 180_000).toISOString() }]}
      canWrite={false}
      showAddress
      unpairWarningText={null}
    />,
  );
  // C-04: the badge holds only the status; the version is a sibling qualifier, no dot.
  expect(html).toMatch(/data-label="상태"[^>]*><span class="[^"]*cellValue[^"]*"><span[^>]*data-tone="success"[^>]*><span[^>]*><\/span>응답함<\/span><span class="[^"]*cellQualifier[^"]*">v2\.3\.1<\/span><\/span><\/td>/);
  expect(html).not.toContain("· v2.3.1");
  // C-01: one child, so the stacked grid keeps 「3분 전 응답함」 in the value column.
  expect(html).toMatch(/data-label="마지막 확인"[^>]*><span><time[^>]*>3분 전<\/time> 응답함<\/span><\/td>/);
});

it.each([[59 * 60_000, "59분 전"], [60 * 60_000, null], [26 * 3_600_000, null]])("writes the date and time once the last answer is an hour old (%i ms)", (age, relative) => {
  const lastSeenAt = new Date(Date.now() - age).toISOString();
  const html = renderToStaticMarkup(
    <NodeList
      nodes={[{ ...node, lastStatus: "unreachable", lastSeenAt }]}
      canWrite={false}
      showAddress
      unpairWarningText={null}
    />,
  );
  const text = html.match(/data-label="마지막 확인"[^>]*>(.*?)<\/td>/)![1]!.replace(/<[^>]+>/g, "");
  if (relative) expect(text).toBe(`${relative} 응답함`);
  else expect(text).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC\S* 응답함$/);
});

it("leaves the column 「주소」 out for a role that gets no addresses, with and without nodes", () => {
  const render = (nodes: NodeView[], showAddress: boolean) => renderToStaticMarkup(
    <NodeList nodes={nodes} canWrite={false} showAddress={showAddress} unpairWarningText={null} />,
  );
  const viewer = render([{ ...node, baseUrl: "" }], false);
  expect(viewer).not.toContain("주소");
  expect(viewer.match(/<th\b/g)).toHaveLength(3);
  expect(viewer.match(/<td\b/g)).toHaveLength(3);
  expect(render([], false)).toMatch(/<td[^>]*colSpan="3"/);
  // An editor may not connect nodes either, but gets the addresses.
  const editor = render([node], true);
  expect(editor).toContain('data-label="주소"');
  expect(editor).toContain("https://node.example.test");
});

it.each([["admin", true, true], ["editor", false, true], ["viewer", false, false]])("the page gives %s the column by role, not by the right to connect nodes", async (role, canWrite, shown) => {
  reads.view.mockResolvedValue({ nodes: [{ ...node, baseUrl: shown ? node.baseUrl : "" }], canWrite, unpairWarningText: null });
  reads.session.mockResolvedValue({ user: { role } });
  const html = renderToStaticMarkup(await NodesPage({ searchParams: Promise.resolve({}) }));
  expect(html.includes('data-label="주소"')).toBe(shown);
});
