import { expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
const raw = vi.hoisted(() => ({ payload: {} as unknown, shell: vi.fn().mockResolvedValue({ available: false }) }));
vi.mock("@/lib/operations-shell-data", () => ({ readOperationsShellData: raw.shell }));
vi.mock("@/lib/node-page", () => {
  const load = async (args: { toViewModel: (data: unknown) => unknown }) => ({ ok: true, effectiveRole: "editor", node: {}, data: args.toViewModel(raw.payload) });
  return { loadNodePage: load, loadNodePageAll: load };
});
vi.mock("react", async original => ({ ...await original<typeof import("react")>(), useActionState: () => [{ ok: false }, () => {}, false] }));
vi.mock("next/navigation", () => ({ usePathname: () => "/", useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
import EditUpstream from "@/app/(node)/nodes/[id]/reverse-proxy/upstreams/[upstreamId]/edit/page";
import UpstreamDetail from "@/app/(node)/nodes/[id]/reverse-proxy/upstreams/[upstreamId]/page";
import EditStream from "@/app/(node)/nodes/[id]/stream/[streamId]/edit/page";
import StreamDetail from "@/app/(node)/nodes/[id]/stream/[streamId]/page";
import ServerDetail from "@/app/(node)/nodes/[id]/reverse-proxy/[sid]/page";

it("node upstream edit/detail preserve the node's saved runtime DNS flag", async () => {
  raw.payload = { upstream: { id: "u", name: "pool", servers: ["px-web:3001"], resolveAtRuntime: true } };
  const edit = renderToStaticMarkup(await EditUpstream({ params: Promise.resolve({ id: "n", upstreamId: "u" }) }));
  const detail = renderToStaticMarkup(await UpstreamDetail({ params: Promise.resolve({ id: "n", upstreamId: "u" }) }));
  expect(edit).toMatch(/name="resolveAtRuntime"[^>]*value="true"/); expect(detail).toContain("실행 중에 이름 확인");
  expect(edit).toMatch(/<\/h1><\/div><div [^>]*>pool<\/div>/);
});
it("node TCP/UDP stream edit/detail preserve the node's saved runtime DNS flag", async () => {
  for (const protocol of ["tcp", "udp"]) {
    raw.payload = { stream: { id: "l", listen: 15555, protocol, proxyPass: "px-web:3001", enabled: true, resolveAtRuntime: true } };
    const edit = renderToStaticMarkup(await EditStream({ params: Promise.resolve({ id: "n", streamId: "l" }) }));
    const detail = renderToStaticMarkup(await StreamDetail({ params: Promise.resolve({ id: "n", streamId: "l" }) }));
    expect(edit).toMatch(/name="resolveAtRuntime"[^>]*value="true"/); expect(detail).toContain("실행 중에 이름 확인");
    expect(edit).toMatch(new RegExp(`</h1></div><div [^>]*>15555/${protocol.toUpperCase()}</div>`));
  }
});

it("node Stream shows its own excluded row with a separate application snapshot", async () => {
  raw.payload = { stream: { id: "l", listen: 15555, protocol: "tcp", proxyPass: "db.example.test:5432", enabled: true } };
  raw.shell.mockResolvedValueOnce({ available: true, pendingDiff: {
    servers: [], upstreams: [], hasChanges: true,
    streams: [{ key: "l", label: "15555/TCP", status: "skipped", reason: "노드 대상 없음", changes: [] }],
  } });
  const html = renderToStaticMarkup(await StreamDetail({ params: Promise.resolve({ id: "target-node", streamId: "l" }) }));
  expect(raw.shell).toHaveBeenLastCalledWith("target-node");
  expect(html).toContain(">확인 필요<");
  expect(html).toContain("적용에서 제외됨");
  expect(html).toContain("노드 대상 없음");
});

it.each([
  ["server", () => ServerDetail({ params: Promise.resolve({ id: "target-node", sid: "record" }) })],
  ["Stream", () => StreamDetail({ params: Promise.resolve({ id: "target-node", streamId: "record" }) })],
] as const)("node %s tells once that its apply state could not be read", async (_kind, page) => {
  const unread = "적용 상태를 읽지 못했습니다";
  const render = async (enabled: boolean, shell: unknown) => {
    raw.payload = {
      server: { server: { id: "record", serverName: "app.example.test", listen: 80, enabled, config: {}, upstreamId: null, certificateId: null } },
      upstreams: { upstreams: [] }, certificates: { certificates: [] },
      stream: { id: "record", listen: 15555, protocol: "tcp", proxyPass: "db.example.test:5432", enabled },
    };
    raw.shell.mockResolvedValueOnce(shell);
    const html = renderToStaticMarkup(await page());
    expect(raw.shell).toHaveBeenLastCalledWith("target-node");
    return html;
  };
  const failed = await render(true, { available: false });
  expect(failed).toContain(">확인 불가<");
  expect(failed.split(unread)).toHaveLength(2);
  expect(failed).toMatch(new RegExp(`data-tone="neutral"[^>]*role="status"[^>]*>(?:(?!data-tone=)[\\s\\S])*${unread}`));
  expect(failed).not.toContain("적용에서 제외됨");

  const off = await render(false, { available: false });
  expect(off).toContain(">비활성<");
  expect(off).not.toContain(unread);

  const diff = { servers: [], streams: [], upstreams: [], hasChanges: false };
  const read = await render(true, { available: true, pendingDiff: diff });
  expect(read).toContain(">활성<");
  expect(read).not.toContain(unread);

  const skipped = [{ key: "record", label: "record", status: "skipped", reason: "노드 대상 없음", changes: [] }];
  const left = await render(true, { available: true, pendingDiff: { ...diff, servers: skipped, streams: skipped, hasChanges: true } });
  expect(left.split("적용에서 제외됨")).toHaveLength(2);
  expect(left).not.toContain("적용 제외:");
  expect(left).not.toContain(unread);
});
