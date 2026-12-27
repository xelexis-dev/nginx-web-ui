import { Children, isValidElement, type ReactNode } from "react";
import styles from "./overview.module.css";
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { OverviewVM } from "@/lib/overview-data";
import { OperationsOverview } from "./overview";

// An editor's overview: every permission that could offer creating a reverse proxy.
const vm: OverviewVM = {
  email: "ops@example.test",
  counts: { serverTotal: 2, serverActive: 1, streamTotal: 0, streamActive: 0, audit24h: 3 },
  gauge: null,
  servers: {
    ok: true,
    data: { rows: [], total: 2, attention: 0, pendingCount: 0, pendingHasBaseline: true, pendingItems: [], canApply: true, canWrite: true, certificatesUnknown: false },
  },
  certificates: { ok: true, data: { total: 0, expiring: 0, failed: 0 } },
  nodes: { ok: true, data: [] },
  events: { ok: true, data: [] },
  lastApply: { ok: true, data: null },
};

describe("OperationsOverview", () => {
  // The overview summarises; it does not create. 「새 서버」 registered a reverse proxy, not a server,
  // so it is gone: creation stays on the reverse-proxy list.
  it("offers no new-server action, even to a user who may create", () => {
    const html = renderToStaticMarkup(<OperationsOverview vm={vm} />);
    expect(html).not.toContain("새 서버");
    expect(html).not.toMatch(/href="\/reverse-proxy\/new"/);
    expect(html).toMatch(/href="\/reverse-proxy"/);
  });
});

it.each([false, true])("keeps the collapsed disclosure when the hidden upstream is missing: %s", (missingUpstream) => {
  const label = missingUpstream ? "Upstream 없음" : "proxy_pass: http://static.test";
  if (!vm.servers.ok) throw new Error("fixture");
  const servers: OverviewVM["servers"] = {
    ok: true,
    data: {
      ...vm.servers.data,
      rows: [{
        id: "s1",
        serverName: "api.example.test",
        listen: 80,
        enabled: true,
        certificateId: null,
        pending: false,
        health: { tone: "error", label: "확인 필요", reason: "적용 제외: 대상 없음" },
        tls: { tone: "neutral", label: "HTTP", problem: null, unknown: false },
        targetLabel: `/api → upstream: api_pool · /static → ${label}`,
        targets: [
          { path: "/api", label: "upstream: api_pool" },
          { path: "/static", label, missingUpstream },
        ],
      }],
    },
  };
  const html = renderToStaticMarkup(<OperationsOverview vm={{ ...vm, servers }} />);
  const table = html.match(/<table[^>]*aria-label="서버 상태"[^>]*>.*?<\/table>/)?.[0];
  expect(table?.match(/<td[^>]*data-cell="primary"[^>]*>.*?<\/td>/)?.[0]).not.toContain("적용 제외: 대상 없음");
  expect(table).toMatch(/role="tooltip" hidden=""[^>]*>적용 제외: 대상 없음</);
  expect(html).toContain(">적용 제외: 대상 없음</span>");
  expect(html).toContain(">/api<");
  expect(html).toContain(">upstream: api_pool<");
  expect(html).toMatch(/<button[^>]*aria-expanded="false"[^>]*>\+1<span[^>]*> 경로 더 보기<\/span>/);
  expect(html).not.toContain("/static");
  expect(html).not.toContain("Upstream 없음");
});

it.each([0,2])("overview never claims unconfirmed settings are applied with %s changes", (pendingCount) => {
  if (!vm.servers.ok) throw new Error("fixture");
  const servers = {ok: true as const, data: {...vm.servers.data, pendingCount, pendingHasBaseline: false}};
  const html = renderToStaticMarkup(<OperationsOverview vm={{...vm, servers}} />);
  expect(html).toContain("동작 중인 설정을 확인하지 못했습니다. 다시 적용하세요.");
  expect(html).not.toContain("모든 변경이 nginx에 반영되어 있습니다");
});

it("names an item that an apply left out in the pending list", () => {
  if (!vm.servers.ok) throw new Error("fixture");
  const servers = { ok: true as const, data: { ...vm.servers.data, pendingCount: 2, pendingItems: [
    { key: "a", label: "new.example.test:80", status: "added" },
    { key: "b", label: "out.example.test:80", status: "skipped" },
  ] } };
  const html = renderToStaticMarkup(<OperationsOverview vm={{ ...vm, servers }} />);
  const card = html.slice(html.indexOf("미적용 변경 2건"), html.indexOf(">구성</h2>"));
  expect(card.match(/<li\b/g)).toHaveLength(2);
  expect(card.replace(/<[^>]*>/g, " ")).toMatch(/new\.example\.test:80\s+추가\s+out\.example\.test:80\s+적용에서 제외됨/);
});

it("tells on the label of a left-out item whether earlier settings still run, and why it was left out", () => {
  if (!vm.servers.ok) throw new Error("fixture");
  const servers = { ok: true as const, data: { ...vm.servers.data, pendingCount: 4, pendingItems: [
    { key: "a", label: "out.example.test:80", status: "skipped", reason: "대상 없음", keepsPrevious: false },
    { key: "b", label: "kept.example.test:80", status: "skipped", reason: "포트 충돌", keepsPrevious: true },
    { key: "c", label: "bare.example.test:80", status: "skipped" },
    { key: "d", label: "gone.example.test:80", status: "removed", reason: "포트 충돌", keepsPrevious: false },
  ] } };
  const html = renderToStaticMarkup(<OperationsOverview vm={{ ...vm, servers }} />);
  const card = html.slice(html.indexOf("미적용 변경 4건"), html.indexOf(">구성</h2>"));
  const [out, kept, bare, gone] = card.split("<li").slice(1);
  expect(out).toContain("이 항목은 지금 동작하지 않습니다.<br/>대상 없음");
  expect(kept).toContain("이전 설정을 유지합니다.<br/>포트 충돌");
  expect(kept).not.toContain("지금 동작하지 않습니다");
  expect(bare).toContain("이 항목은 지금 동작하지 않습니다.");
  expect(bare).not.toContain("<br");
  for (const row of [out, kept, bare]) expect(row).toContain(styles.excluded);
  // The next apply deletes it: no word about an earlier refusal.
  expect(gone).toContain("삭제");
  expect(gone).not.toContain("tooltip");
});

it("keeps one page heading and reports only the supplied attention counts", () => {
  if (!vm.servers.ok) throw new Error("fixture");
  const html = renderToStaticMarkup(<OperationsOverview vm={{...vm, servers: {ok:true, data:{...vm.servers.data, attention:1}}}} />);
  expect(html.match(/<h1\b/g)).toHaveLength(1);
  expect(html).not.toContain("저장된 설정·인증서 기준");
  expect(html).toContain("1개");
  expect(html).not.toContain("p95");
});

it("discloses attention items outside the supplied row slice", () => {
  if (!vm.servers.ok) throw new Error("fixture");
  const html = renderToStaticMarkup(<OperationsOverview vm={{...vm, servers:{ok:true, data:{...vm.servers.data, attention:3}}}} />);
  expect(html).toContain("외 3건");
  expect(html).toContain("전체 보기");
  expect(html).toContain("개요");
});

it("shows only the node count and list link, without node identities", () => {
  const nodes = [
    { id:"private-node-a", name:"private-node-name-a", tone:"success" as const, status:"private-node-status-a", version:"private-node-version-a" },
    { id:"private-node-b", name:"private-node-name-b", tone:"error" as const, status:"private-node-status-b", version:"private-node-version-b" },
  ];
  const html = renderToStaticMarkup(<OperationsOverview vm={{...vm, nodes:{ok:true, data:nodes}}} />);
  expect(html.replace(/<[^>]*>/g, "")).toContain("연결된 노드 2대");
  expect(html).toContain('href="/nodes"');
  expect(html).not.toMatch(/href="\/nodes\//);
  for (const node of nodes) for (const value of [node.id, node.name, node.status, node.version]) expect(html).not.toContain(value);
});

it("keeps empty, failed and forbidden node states", () => {
  const render = (nodes: OverviewVM["nodes"]) => renderToStaticMarkup(<OperationsOverview vm={{...vm, nodes}} />).replace(/<[^>]*>/g, "");
  expect(render({ok:true, data:[]})).toContain("연결된 노드가 없습니다.");
  expect(render({ok:false, reason:"error", message:"노드 목록 읽기 실패"})).toContain("읽지 못했습니다: 노드 목록 읽기 실패");
  expect(render({ok:false, reason:"forbidden"})).not.toContain("노드 관리");
});

it("groups overview panels into two independent content stacks", () => {
  const page = OperationsOverview({ vm });
  const sections = Children.toArray(page.props.children).find((child) => isValidElement<{className?: string}>(child) && child.props.className === styles.sections);
  if (!isValidElement<{children: ReactNode}>(sections)) throw new Error("Missing overview sections");
  const grid = Children.toArray(sections.props.children).find((child) => isValidElement<{className?: string}>(child) && child.props.className === styles.overviewGrid);
  if (!isValidElement<{children: ReactNode}>(grid)) throw new Error("Missing overview grid");
  const stacks = Children.toArray(grid.props.children);
  const headings = stacks.map((stack) => [...renderToStaticMarkup(stack).matchAll(/<h2[^>]*>(.*?)<\/h2>/g)].map((match) => match[1]));
  expect(headings).toEqual([["서버 상태", "최근 이벤트"], ["확인 필요", "미적용 변경 0건", "구성", "노드"]]);
});

it("keeps missing gauge data visible without extra help for a populated gauge", () => {
  const missing = renderToStaticMarkup(<OperationsOverview vm={vm} />);
  expect(missing).toContain("nginx 수치를 아직 수집하지 못했습니다.");
  const ready = renderToStaticMarkup(<OperationsOverview vm={{ ...vm, gauge: {active: 1, requests: 1, waiting: 0, reading: 0, writing: 1, accepts: 1, handled: 1} }} />);
  expect(ready).toContain("활성 연결");
  expect(ready).not.toContain("stub_status 스냅샷");
});

it("uses a shared telemetry surface and configuration facts", () => {
  const html = renderToStaticMarkup(<OperationsOverview vm={vm} />);
  expect(html).toMatch(/<h2[^>]*>nginx 현황<\/h2>/);
  expect(html).toContain('data-layout="grid"');
  expect(html).toContain('data-columns="1"');
  expect(html).not.toContain("로컬 서버");
});

it("frames all overview sections and keeps only records flush", () => {
  const html = renderToStaticMarkup(<OperationsOverview vm={vm} />);
  expect(html.match(/<section\b[^>]*data-variant="boxed"/g)).toHaveLength(7);
  expect(html.match(/<section\b[^>]*data-flush=""/g)).toHaveLength(2);
  expect(html.match(/data-ruled="false"/g)).toHaveLength(1);
  expect(html.match(/<h2\b/g)).toHaveLength(7);
  for (const href of ["/metrics", "/reverse-proxy", "/stream", "/certificates", "/audit", "/history", "/nodes"]) {
    expect(html).toContain(`href="${href}"`);
  }
});

it("says that TLS cannot be checked while the certificate states cannot be read", () => {
  if (!vm.servers.ok) throw new Error("fixture");
  const { data } = vm.servers;
  const view = (certificatesUnknown: boolean) => {
    const servers: OverviewVM["servers"] = { ok: true, data: { ...data, certificatesUnknown, rows: [{
      id: "s1", serverName: "app.example.test", listen: 80, enabled: true, certificateId: "c1", pending: false,
      health: { tone: "success", label: "활성", reason: null },
      tls: { tone: "neutral", label: "확인 불가", problem: null, unknown: true },
      targetLabel: "proxy_pass: http://app.test", targets: [],
    }] } };
    return renderToStaticMarkup(<OperationsOverview vm={{ ...vm, servers }} />);
  };
  expect(view(true)).toContain("인증서 상태를 읽지 못해 TLS를 확인할 수 없습니다.");
  expect(view(false)).not.toContain("인증서 상태를 읽지 못해");
});

it("renders the server empty state in its centred inset", () => {
  const html = renderToStaticMarkup(<OperationsOverview vm={vm} />);
  expect(html).toMatch(new RegExp(`class="${styles.emptyInset}"><div[^>]*data-align="center"><p[^>]*>등록된 서버가 없습니다[.]</p>`));
});
