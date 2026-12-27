import { beforeEach, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { HistoryDetail } from "./history-detail";
import { HistoryList } from "./history-list";
import { AuditList } from "../audit/audit-list";
import { AuditDetail } from "../audit/audit-detail";
import { ActionFilter } from "../audit/action-filter";
import { RollbackButton } from "@/app/(app)/history/rollback-button";
import type { NodeHistoryDetailData } from "@repo/contracts";
import NodeHistoryPage from "@/app/(node)/nodes/[id]/history/page";
import NodeHistoryDetailPage from "@/app/(node)/nodes/[id]/history/[sid]/page";
import HistoryDetailPage from "@/app/(app)/history/[id]/page";
const mocks = vi.hoisted(() => ({ push: vi.fn(), actions: vi.fn(), read: vi.fn(), shell: vi.fn() }));
vi.mock("@/lib/api-page", () => ({ readPageView: mocks.read }));
vi.mock("@/lib/operations-shell-data", () => ({ readOperationsShellData: mocks.shell }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: mocks.push }) }));
vi.mock("@/lib/use-api-action", () => ({
  useApiAction: (action: unknown) => {
    mocks.actions(action);
    return async () => null;
  },
}));
beforeEach(() => {
  vi.clearAllMocks();
  mocks.shell.mockReset().mockResolvedValue({ available: false });
});
const rows = ["first", "second"].map((id) => ({
  id,
  iso: "2026-11-11T09:00:00Z",
  label: id,
  actorEmail: null,
  upstreamCount: 2,
  serverCount: 3,
  streamCount: 4,
}));
it.each([true, false])(
  "marks only the latest applied row; details=%s",
  (showDetails) => {
    const html = renderToStaticMarkup(
      <HistoryList
        basePath={showDetails ? "/history" : undefined}
        data={{ items: rows, showDetails }}
      />,
    );
    expect(html.match(/<table\b/g)).toHaveLength(1);
    expect(html).toMatch(/<table\b[^>]*data-density="comfortable"/);
    expect(html).toMatch(/<table\b[^>]*data-narrow="summary"/);
    expect(html.match(/data-current=""/g)).toHaveLength(1);
    // C13: the 「현재」 tag keeps the info tone; no class repaints it cobalt.
    expect(html).toMatch(/<span class="[^" ]*badge[^" ]*" data-tone="info" data-size="md" data-variant="soft" data-tag="">현재<\/span>/);
    expect(html).toContain(">적용 이력</h1>");
    expect(html.indexOf('data-current=""')).toBeLessThan(html.indexOf("first"));
    expect(html).toMatch(/<th[^>]*>시간<span[^>]*> UTC\+9<\/span><\/th><th[^>]*>라벨<\/th>/);
    expect(html).toMatch(/data-label="라벨"[^>]*>first<\/td>/);
    if (showDetails) {
      expect(html).toMatch(/href="\/history\/first"[^>]*><time[^>]*>2026-11-11 18:00:00<span[^>]*> UTC\+9<\/span><\/time><\/a>/);
      expect(html).toContain("system");
      expect(html).toMatch(/<th[^>]*>Servers<\/th><th[^>]*>Upstreams<\/th><th[^>]*>Streams<\/th>/);
      expect(html).toMatch(/data-label="Servers"[^>]*>3<\/td><td[^>]*data-label="Upstreams"[^>]*>2<\/td><td[^>]*data-label="Streams"[^>]*>4<\/td>/);
    } else {
      expect(html).not.toContain("Upstreams");
      expect(html).not.toContain("system");
      expect(html).not.toContain('href="/history/');
    }
  },
);
it("keeps empty history unmarked", () => {
  const html = renderToStaticMarkup(
    <HistoryList data={{ items: [], showDetails: true }} />,
  );
  expect(html).toContain("적용 이력이 없습니다.");
  expect(html).not.toContain("data-current");
  expect(html).toMatch(/<td[^>]*colSpan="6"[^>]*>.*적용 이력이 없습니다\./s);
});
it.each(["/audit", "/nodes/node-a/audit"])(
  "preserves page/action navigation at %s",
  (basePath) => {
    const data = {
      items: [
        {
          id: "event-a",
          at: "2026-11-28T09:00:00Z",
          actorEmail: null,
          actorLabel: "gateway",
          action: "config.apply",
          target: null,
        },
      ],
      total: 3,
      page: 2,
      totalPages: 3,
      actions: ["config.apply"],
      actionFilter: "config.apply",
    };
    const html = renderToStaticMarkup(
      <AuditList data={data} basePath={basePath} />,
    );
    expect(html).toMatch(/<table\b[^>]*data-density="dense"/);
    expect(html).toMatch(/<table\b[^>]*data-narrow="summary"/);
    expect(html).toContain(`href="${basePath}?action=config.apply"`);
    expect(html).toContain(`href="${basePath}?action=config.apply&amp;page=3"`);
    const row = html.match(/<tbody>(.*?)<\/tbody>/s)?.[1] ?? "";
    expect(row.match(/<a\b/g)).toHaveLength(1);
    expect(row).toMatch(/aria-label="2026-11-28 18:00:00 · config.apply"[^>]*><time[^>]*>2026-11-28 18:00:00<span[^>]*> UTC\+9<\/span><\/time><\/a>/);
    expect(row).toContain(`href="${basePath}/event-a"`);
    expect(html).not.toContain(">상세</th>");
    expect(html).toContain("gateway");
    expect(html.indexOf("다음")).toBeLessThan(html.lastIndexOf("</section>"));
    const select = ActionFilter({
      actions: data.actions,
      selected: data.actionFilter,
      basePath,
    }).props.children;
    select.props.onChange("server update&x");
    expect(mocks.push).toHaveBeenLastCalledWith(
      `${basePath}?action=server+update%26x`,
    );
    select.props.onChange("");
    expect(mocks.push).toHaveBeenLastCalledWith(basePath);
  },
);
it.each([1, 3])("keeps disabled boundary paging at page %s", (page) => {
  const html = renderToStaticMarkup(
    <AuditList
      basePath="/audit"
      data={{
        items: [],
        total: 0,
        page,
        totalPages: 3,
        actions: [],
        actionFilter: "",
      }}
    />,
  );
  expect(html).toContain("감사 로그가 없습니다.");
  expect(html).toContain("disabled");
  expect(html).not.toContain(`page=${page === 1 ? 0 : 4}`);
});
it("keeps audit raw records and missing-value fallbacks in key-value sections", () => {
  const html = renderToStaticMarkup(
    <AuditDetail
      basePath="/nodes/n/audit"
      data={{
        action: "config.apply",
        at: "2026-11-28T09:00:00Z",
        actorEmail: null,
        actorLabel: null,
        target: null,
        ip: null,
        beforeJson: '{"secretPlaceholder":false}',
        afterJson: null,
      }}
    />,
  );
  expect(html).toContain('data-columns="2"');
  expect(html).toContain('data-layout="grid"');
  // The title is the action: no fact repeats it.
  expect([...html.matchAll(/<dt>([^<]*)<\/dt>/g)].map((term) => term[1])).toEqual(["시간", "사용자", "대상", "IP"]);
  expect(html.match(/config\.apply/g)).toHaveLength(1);
  expect(html).toContain("system");
  expect(html).toContain("secretPlaceholder");
  expect(html).toContain('href="/nodes/n/audit"');
});
it("uses one empty state for missing audit values and keeps both raw panes above the diff limit", () => {
  const common = { action: "login", at: "2026-11-28T09:00:00Z", actorEmail: null, actorLabel: null, target: null, ip: null };
  const empty = renderToStaticMarkup(<AuditDetail basePath="/audit" data={{ ...common, beforeJson: null, afterJson: null }} />);
  expect(empty.match(/이전 값과 이후 값이 없습니다\./g)).toHaveLength(1);
  expect(empty).not.toContain('data-variant="code"');

  const before = "before\n".repeat(2_000);
  const fallback = renderToStaticMarkup(<AuditDetail basePath="/audit" data={{ ...common, beforeJson: before, afterJson: "after" }} />);
  expect(fallback.match(/data-variant="code"/g)).toHaveLength(2);
  expect(fallback).toContain(">이전</h2>");
  expect(fallback).toContain(">이후</h2>");
  expect(fallback).not.toContain("변경 없음");
});

it("keeps local rollback command bound to its snapshot and quiet on the page", () => {
  const html = renderToStaticMarkup(
    <RollbackButton snapshotId="snapshot-a" confirmLabel="운영" />,
  );
  expect(mocks.actions).toHaveBeenCalledWith({
    id: "history.rollback",
    args: ["snapshot-a"],
  });
  expect(html).toContain("secondary");
  expect(html).not.toContain("nwui-btn-primary");
});
const node = { id: "node-a", name: "운영" };
const nodeListPath = "/nodes/node-a/history";
const params = Promise.resolve({ id: node.id, sid: "snapshot-a" });
const nodeDetail: NodeHistoryDetailData = {
  snapshot: { id: "snapshot-a", label: "이전" },
  iso: rows[0]!.iso,
  upstreams: [],
  servers: [],
  streams: [],
  diff: { hasChanges: false, upstreams: [], servers: [], streams: [] },
  comparison: "compared",
  canRollback: true,
};

it("links node snapshots by time to the gateway detail and keeps the list free of row actions", async () => {
  mocks.read.mockResolvedValueOnce({ ok: true, node, data: { snapshots: [
    { id: "a/b", label: "이전", createdAt: rows[0]!.iso },
    { id: "unlabelled", label: null, createdAt: "2026-11-11T09:00:01Z" },
    { id: "blank", label: "", createdAt: "2026-11-11T09:00:02Z" },
    { id: "via", label: "apply via gateway:gw-seoul", createdAt: "2026-11-11T09:00:03Z" },
    { id: "rb", label: "rollback ← rollback ← apply @ 2026-11-11T08:59:58.120Z", createdAt: "2026-11-11T09:00:04Z" },
    { id: "local", label: "apply @ 2026-11-11T09:00:05.300Z", createdAt: "2026-11-11T09:00:05Z" },
  ] } });
  const html = renderToStaticMarkup(await NodeHistoryPage({ params }));
  expect(mocks.read).toHaveBeenCalledWith(nodeListPath, {});
  expect(html).not.toContain("최근 100건을 표시하며");
  const body = html.match(/<tbody>(.*?)<\/tbody>/s)?.[1] ?? "";
  expect(body).toMatch(/href="\/nodes\/node-a\/history\/a%2Fb"[^>]*><time[^>]*>2026-11-11 18:00:00<span[^>]*> UTC\+9<\/span><\/time><\/a>/);
  expect(body).not.toContain("aria-label");
  expect([...body.matchAll(/data-label="라벨"[^>]*>(.*?)<\/td>/g)].map((m) => m[1]))
    .toEqual(["이전", "—", "—", "적용 · gw-seoul", "롤백 ← 롤백 ← 2026-11-11 17:59", "적용"]);

  expect(html).not.toContain("스냅샷 내용은 노드에서만 볼 수 있습니다.");
  expect(html).not.toContain("노드에서 열기");
  expect(html).not.toContain("이 스냅샷으로 롤백");
  expect(html).not.toContain("조작");
});

it.each([
  ["compared", "이전 스냅샷과 같습니다."],
  ["first", "최초 스냅샷입니다."],
  ["previous_deleted", "이전 스냅샷은 노드에서 지워졌습니다."],
  ["outside_recent", "이전 스냅샷은 최근 100건 밖이라 확인할 수 없습니다."],
] as const)("renders the node comparison state %s", async (comparison, message) => {
  mocks.read.mockResolvedValueOnce({ ok: true, node, data: { ...nodeDetail, comparison } });
  const html = renderToStaticMarkup(await NodeHistoryDetailPage({ params }));
  expect(mocks.read).toHaveBeenCalledWith(`${nodeListPath}/snapshot-a`, {});
  expect(html).toContain(message);
  expect(html).toContain(`href="${nodeListPath}"`);
  expect(html).toContain("적용 이력 목록");
  expect(html).not.toContain("사용자");
  expect(html).not.toContain("노드에서 열기");
  expect(html.indexOf("<form")).toBeLessThan(html.indexOf("</header>"));
  expect(mocks.actions).toHaveBeenCalledWith({ id: "node.rollbackNodeSnapshot", args: [node.id, "snapshot-a"] });
});

const lostChanges = "마지막으로 적용에 성공한 뒤 저장한 변경은 사라집니다.";
const rollbackPages = [
  {
    target: "gateway",
    shellArgs: [],
    render: async () => {
      mocks.read.mockResolvedValueOnce({ ...nodeDetail, isFirst: false });
      return renderToStaticMarkup(await HistoryDetailPage({ params: Promise.resolve({ id: "snapshot-a" }) }));
    },
  },
  {
    target: "node",
    shellArgs: [node.id],
    render: async () => {
      mocks.read.mockResolvedValueOnce({ ok: true, node, data: nodeDetail });
      return renderToStaticMarkup(await NodeHistoryDetailPage({ params }));
    },
  },
];

it.each(rollbackPages)("takes the rollback warning from the count the $target page reads at each load", async ({ shellArgs, render }) => {
  // The layout keeps the zero of its own read; another tab then saves a change.
  mocks.shell.mockResolvedValueOnce({ available: true, pendingCount: 0 });
  const before = await render();
  expect(before).toContain("현재 설정을 이 스냅샷으로 덮어씁니다.");
  expect(before).not.toContain(lostChanges);
  mocks.shell.mockResolvedValueOnce({ available: true, pendingCount: 1, pendingHasBaseline: false });
  expect(await render()).toContain(lostChanges);
  expect(mocks.shell.mock.calls).toEqual([shellArgs, shellArgs]);
});

it.each(rollbackPages)("keeps the rollback warning when the $target page cannot read the count", async ({ render }) => {
  expect(await render()).toContain(lostChanges);
  expect(mocks.shell).toHaveBeenCalledOnce();
});

it("names a node snapshot by its time and reads its label in the 라벨 fact", async () => {
  mocks.read.mockResolvedValueOnce({ ok: true, node, data: { ...nodeDetail, snapshot: { id: "snapshot-a", label: "apply via gateway:gw-seoul" } } });
  const html = renderToStaticMarkup(await NodeHistoryDetailPage({ params }));
  expect(html).toMatch(/<h1[^>]*>(?:<[^>]+>)*<time[^>]*>2026-11-11 18:00:00<\/time>/);
  expect(html).toMatch(/<dd[^>]*>적용 · gw-seoul<\/dd>/);
  expect(html).not.toContain("apply via");
});

it("renders a node diff with raw snapshots for a user who cannot roll back", async () => {
  const upstream = { id: "u1", name: "backend", servers: ["192.0.2.20:8080"], version: "7" };
  const diff = { hasChanges: true, upstreams: [{ key: "u1", label: "backend", status: "added", changes: [] }], servers: [], streams: [] };
  mocks.read.mockResolvedValueOnce({ ok: true, node, data: { ...nodeDetail, upstreams: [upstream], diff, canRollback: false } });
  const html = renderToStaticMarkup(await NodeHistoryDetailPage({ params }));
  expect(html).toContain("backend");
  expect(html).toContain('role="tablist" aria-label="스냅샷 원문"');
  expect(html).toMatch(/role="tab"[^>]*aria-selected="true"[^>]*tabindex="0"[^>]*>Servers <span>0<\/span>/);
  expect(html).toMatch(/role="tab"[^>]*aria-selected="false"[^>]*>Upstreams <span>1<\/span>/);
  expect(html).toContain("이 스냅샷에는 Server가 없습니다.");
  expect(html).not.toContain("변경 없음");
  expect(html).not.toContain("<form");
  expect(mocks.actions).not.toHaveBeenCalled();
});

it.each([
  { kind: "not_found", title: "그 스냅샷을 노드에서 찾을 수 없습니다", link: nodeListPath },
  { kind: "unreachable", title: "노드에 연결할 수 없습니다", link: `${nodeListPath}/snapshot-a` },
  { kind: "node_error", title: "스냅샷 응답이 1 MiB를 초과해 열 수 없습니다.", link: `${nodeListPath}/snapshot-a` },
])("renders a node detail failure for $kind", async ({ kind, title, link }) => {
  mocks.read.mockResolvedValueOnce({ ok: false, nodeError: {
    nodeId: node.id, retryHref: `${nodeListPath}/snapshot-a`, listHref: nodeListPath,
    subject: "그 스냅샷을", failure: { kind, message: "원격 응답" },
    nodeErrorTitle: kind === "node_error" ? title : undefined,
  } });
  const html = renderToStaticMarkup(await NodeHistoryDetailPage({ params }));
  expect(html).toMatch(/<h1[^>]*>적용 이력<\/h1>/);
  expect(html).toContain(title);
  expect(html).toContain(`href="${link}"`);
  expect(html).not.toContain("노드의 로그를 확인하세요.");
  expect(html).not.toContain("<form");
});

it.each([false, true])("preserves raw snapshot records and rollback permission; write=%s", canRollback => {
 const server = {
   id: "server-a", serverName: "backend", listen: 8080, enabled: true,
   upstreamId: null, certificateId: null,
   config: { proxyPass: "192.0.2.20:8080" }, version: "7",
 };
 const html = renderToStaticMarkup(<HistoryDetail data={{ snapshot: { id: "snapshot-a", label: null, actorId: null, actorEmail: null, createdAt: rows[0]!.iso, data: { upstreams: [], servers: [server], streams: [] } }, iso: rows[0]!.iso, upstreams: [], servers: [server], streams: [], diff: { hasChanges: false, upstreams: [], servers: [], streams: [] }, isFirst: false, canRollback }} />);
 expect(html).toContain("192.0.2.20:8080");expect(html).toContain("proxyPass");expect(html).toContain('data-bounded=""');expect(html).toContain("version");expect(html).toContain("이전 스냅샷과 같습니다.");
 expect(html).toContain('data-columns="2"');
 if (canRollback) { expect(html.indexOf("<form")).toBeLessThan(html.indexOf("</header>"));expect(mocks.actions).toHaveBeenCalledWith({id:"history.rollback",args:["snapshot-a"]}); }
 else { expect(html).not.toContain("<form");expect(mocks.actions).not.toHaveBeenCalled(); }
});

it.each([true, false])(
  "renders empty history inside a spanning table row; details=%s",
  (showDetails) => {
    const html = renderToStaticMarkup(
      <HistoryList
        data={{ items: [], showDetails }}
      />,
    );
    expect(html).toMatch(
      new RegExp(
        `<td[^>]*colSpan="${showDetails ? 6 : 2}"[^>]*>.*적용 이력이 없습니다\\.`,
        "s",
      ),
    );
  },
);
it.each(["", "config.apply"])(
  "distinguishes filtered audit empty state; filter=%s",
  (actionFilter) => {
    const html = renderToStaticMarkup(
      <AuditList
        basePath="/audit"
        data={{
          items: [],
          total: 0,
          page: 1,
          totalPages: 1,
          actions: [],
          actionFilter,
        }}
      />,
    );
    expect(html).toMatch(/<td[^>]*colSpan="4"[^>]*>.*<p[^>]*>/s);
    expect(html).toContain(
      actionFilter
        ? "해당 액션의 감사 로그가 없습니다."
        : "감사 로그가 없습니다.",
    );
  },
);

it.each([
  ["rollback ← apply @ 2026-11-11T08:59:58.120Z", "롤백 ← 2026-11-11 17:59"],
  ["배포 전 점검", "배포 전 점검"],
  [null, "—"],
])("names a gateway snapshot by its time whatever its label; label=%s", (label, fact) => {
  const html = renderToStaticMarkup(<HistoryDetail data={{
    snapshot: { id: "snapshot-a", label, actorId: null, actorEmail: null, createdAt: rows[0]!.iso, data: { upstreams: [], servers: [], streams: [] } },
    iso: rows[0]!.iso, upstreams: [], servers: [], streams: [], isFirst: false, canRollback: true,
    diff: { hasChanges: false, upstreams: [], servers: [], streams: [] },
  }} />);
  expect(html).toMatch(/<h1[^>]*>(?:<[^>]+>)*<time[^>]*>2026-11-11 18:00:00<\/time>/);
  expect(html).toMatch(new RegExp(`<dd[^>]*>${fact}</dd>`));
  expect(html).toContain('data-columns="2"');
  if (label) expect(html.match(/<h1.*?<\/h1>/s)?.[0]).not.toContain(label);
});

it("renders the shared history diff table with explicit missing values", () => {
  const html = renderToStaticMarkup(<HistoryDetail data={{
    snapshot: { id: "snapshot-a", label: "운영", actorId: null, actorEmail: null, createdAt: rows[0]!.iso, data: { upstreams: [], servers: [], streams: [] } },
    iso: rows[0]!.iso, upstreams: [], servers: [], streams: [], isFirst: false, canRollback: false,
    diff: { hasChanges: true, upstreams: [], streams: [], servers: [{ key: "server-a", label: "api.example.test", status: "changed", changes: [{ field: "listen", before: null, after: 8080 }] }] },
  }} />);
  expect(html).toContain('data-variant="panel"');
  for (const title of ["설정", "이전", "이후"]) expect(html).toContain(`<th scope="col">${title}</th>`);
  expect(html).toContain(">없음<");
  expect(html).toContain("8080");
  expect(html).not.toContain("→");
});

it("renders snapshot Upstream names and current certificate names in history", () => {
  const html = renderToStaticMarkup(
    <HistoryDetail
      data={{
        ...nodeDetail,
        canRollback: false,
        diff: {
          hasChanges: true,
          streams: [],
          upstreams: [],
          servers: [{
            key: "server",
            label: "api.test",
            status: "changed",
            changes: [
              { field: "upstreamId", before: null, after: "upstream" },
              { field: "certificateId", before: null, after: "cert" },
            ],
          }],
        },
      }}
      node={{ id: "node", name: "운영 노드", href: "/nodes/node/history/snapshot-a" }}
      names={{ upstream: "app_pool_v2", cert: "와일드카드 (*.example.com)" }}
    />,
  );
  expect(html).toMatch(/title="upstream"[^>]*>app_pool_v2</);
  expect(html).toMatch(/title="cert"[^>]*>와일드카드 \(\*\.example\.com\)</);
});
