import { afterEach, expect, it, vi } from "vitest";
import type { ButtonProps } from "@repo/ui";
import { renderToStaticMarkup } from "react-dom/server";

/**
 * The Operations server list, rendered. What must hold: write controls (row switch, 수정, 새 서버)
 * appear only with write permission; the switch reflects the real enabled state; 미적용 and TLS are
 * said in text; an unreadable certificate list is announced; the metrics explanation is non-interactive.
 */

const disclosure = vi.hoisted(() => ({
  open: false,
  tracking: false,
  onClick: undefined as ButtonProps["onClick"],
  query: undefined as string | undefined,
}));

vi.mock("react", async (original) => {
  const react = await original<typeof import("react")>();
  return {
    ...react,
    useState(initial: unknown) {
      if (initial === "" && disclosure.query !== undefined) {
        const query = disclosure.query;
        disclosure.query = undefined;
        return react.useState(query);
      }
      if (initial === false && disclosure.tracking) {
        const [value] = react.useState(disclosure.open);
        return [value, (next: React.SetStateAction<boolean>) => {
          disclosure.open = typeof next === "function" ? next(disclosure.open) : next;
        }];
      }
      return react.useState(initial);
    },
  };
});

vi.mock("@repo/ui", async (original) => {
  const ui = await original<typeof import("@repo/ui")>();
  return {
    ...ui,
    Button(props: ButtonProps) {
      if (props["aria-controls"]) disclosure.onClick = props.onClick;
      return <ui.Button {...props} />;
    },
  };
});

afterEach(() => {
  disclosure.open = false;
  disclosure.tracking = false;
  disclosure.onClick = undefined;
  disclosure.query = undefined;
});

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));

import { ServerList, type ServerListProps } from "./server-list";
import type { ServerOpsRowVM } from "./server-status";
import { toServerRow } from "./server-vm";
import styles from "@/app/(app)/reverse-proxy/reverse-proxy.module.css";

const row = (over: Partial<ServerOpsRowVM>): ServerOpsRowVM => ({
  id: "s1",
  serverName: "api.example.test www.example.test",
  listen: 443,
  enabled: true,
  targetLabel: "upstream: app_pool",
  targets: [{ path: null, label: "upstream: app_pool" }],
  certificateId: "c1",
  tls: {
    label: "만료 6일 전",
    tone: "warning",
    problem: "인증서 만료 6일 전",
    unknown: false,
  },
  health: { tone: "warning", label: "주의", reason: "인증서 만료 6일 전" },
  pending: true,
  ...over,
});

const props = (over: Partial<ServerListProps> = {}): ServerListProps => ({
  basePath: "/nodes/n1/reverse-proxy",
  data: {
    items: [
      row({}),
      row({
        id: "s2",
        serverName: "old.example.test",
        enabled: false,
        pending: false,
        tls: { label: "HTTP", tone: "neutral", problem: null, unknown: false },
        health: { tone: "neutral", label: "비활성", reason: null },
      }),
    ],
    certificatesUnknown: false,
    canApply: true,
    pendingCount: 1,
    pendingHasBaseline: true,
    pendingDiff: { servers: [], streams: [], upstreams: [], hasChanges: true },
  },
  write: {
    newHref: "/nodes/n1/reverse-proxy/new",
    toggleAction: { id: "node.toggleNodeServer", args: ["n1"] },
  },
  ...over,
});

it("with write permission: a switch per row in its real state, 수정 and 새 서버", () => {
  const html = renderToStaticMarkup(<ServerList {...props()} />);
  expect(html.match(/role="switch"/g)).toHaveLength(2);
  // Status is the column right after the server name.
  expect([...html.matchAll(/<th[^>]*>([^<]*)<\/th>/g)].map((m) => m[1]).slice(0, 3)).toEqual(["서버", "상태", "포트"]);
  expect(html).toContain(
    'aria-checked="true" aria-label="api.example.test 활성"',
  );
  expect(html).toContain(
    'aria-checked="false" aria-label="old.example.test 활성"',
  );
  expect(html).toContain('aria-label="api.example.test 수정"');
  expect(html).toContain('href="/nodes/n1/reverse-proxy/new"');
  // 템플릿은 「템플릿」 탭으로만 간다(머리 버튼 없음).
  expect(html).not.toContain("템플릿으로 생성");
});

it("viewer: no switch, no 수정, no 새 서버 — the table still reads", () => {
  const html = renderToStaticMarkup(<ServerList {...props({ write: null })} />);
  expect(html).not.toContain('role="switch"');
  expect(html).not.toContain("수정");
  expect(html).not.toContain("새 서버");
  expect(html).toContain("api.example.test");
});

it.each([true, false])("marks only port and TLS as optional columns (write: %s)", (canWrite) => {
  const html = renderToStaticMarkup(<ServerList {...props(canWrite ? {} : { write: null })} />);
  const hasColumnClass = (tag: string) => tag.includes(`class="${styles.opsExtraColumn}"`);
  const headers = [...html.matchAll(/<th\b[^>]*>([^<]*)<\/th>/g)];
  expect(headers.filter(([tag]) => hasColumnClass(tag)).map((match) => match[1])).toEqual(["포트", "TLS"]);
  const cells = [...html.matchAll(/<td[^>]*>/g)];
  expect(cells.filter(([tag]) => hasColumnClass(tag)).map(([tag]) => tag.match(/data-label="([^"]+)"/)?.[1]))
    .toEqual(["포트", "TLS", "포트", "TLS"]);
});

it("says 미적용 and TLS in text, shows extra names as a count, removes the metrics guidance", () => {
  const html = renderToStaticMarkup(<ServerList {...props()} />);
  expect(html).toContain('data-state="pending"');
  expect(html).toContain(">미적용<");
  expect(html).toContain("만료 6일 전");
  expect(html).toContain(" +1");
  expect(html).not.toContain("트래픽은 접속 지표에서 봅니다.");
  expect(html).not.toContain('href="/nodes/n1/metrics"');
  expect(html).not.toMatch(/<dt[^>]*>(서버|활성|미적용)<\/dt>/);
  expect(html).not.toContain("2개");
  for (const [label, count] of [
    ["전체", 2],
    ["활성", 1],
    ["비활성", 1],
    ["확인 필요", 1],
  ]) {
    expect(html).toMatch(new RegExp(`<button[^>]*>${label}<span[^>]*>${count}</span></button>`));
  }
});

it.each([
  { tone: "warning", label: "주의", reason: "인증서 만료 6일 전" },
  { tone: "neutral", label: "확인 불가", reason: "TLS 확인 불가" },
] as const)("puts $label details in the status tooltip", (health) => {
  const data = { ...props().data, items: [row({ health })] };
  const html = renderToStaticMarkup(<ServerList {...props({ data })} />);
  const name = html.match(/<td[^>]*data-cell="primary"[^>]*>.*?<\/td>/)?.[0];
  const status = html.match(/<td[^>]*data-cell="status"[^>]*>.*?<\/td>/)?.[0];
  expect(name).toContain("api.example.test");
  expect(name).not.toContain(health.reason);
  expect(status).toMatch(/<button[^>]*aria-describedby="/);
  expect(status).toContain(`>${health.label}<`);
  expect(status).toMatch(new RegExp(`role="tooltip" hidden=""[^>]*>${health.reason}<`));
});

it("announces an unreadable certificate list", () => {
  const html = renderToStaticMarkup(
    <ServerList
      {...props({ data: { ...props().data, certificatesUnknown: true } })}
    />,
  );
  expect(html).toContain("인증서 상태를 읽지 못했습니다");
});

it("no servers: an empty state with 새 서버 only for writers", () => {
  const empty = { ...props().data, items: [] };
  expect(
    renderToStaticMarkup(<ServerList {...props({ data: empty })} />),
  ).toContain("등록된 서버가 없습니다");
  expect(
    renderToStaticMarkup(
      <ServerList {...props({ data: empty, write: null })} />,
    ),
  ).not.toContain("새 서버");
});

const multi = row({
  id: "s3",
  serverName: "multi.example.test",
  targetLabel: "/api → upstream: api_pool · /missing → Upstream 없음 · /static → proxy_pass: http://static.test",
  targets: [
    { path: "/api", label: "upstream: api_pool" },
    { path: "/missing", label: "Upstream 없음", missingUpstream: true },
    { path: "/static", label: "proxy_pass: http://static.test" },
  ],
});

function renderTargetCell(item: ServerOpsRowVM) {
  const html = renderToStaticMarkup(
    <ServerList {...props({ data: { ...props().data, items: [item] }, write: null })} />,
  );
  return /<td[^>]*data-label="대상"[^>]*>[\s\S]*?<\/td>/.exec(html)?.[0] ?? "";
}

function controlledList(cell: string) {
  const id = /aria-controls="([^"]+)"/.exec(cell)?.[1];
  expect(id).toBeTruthy();
  const start = cell.indexOf(`<ul id="${id}"`);
  expect(start).toBeGreaterThanOrEqual(0);
  return cell.slice(start);
}

it("expands and closes the other locations without a missing-upstream badge", () => {
  disclosure.open = false;
  disclosure.tracking = true;
  const closed = renderTargetCell(multi);
  expect(closed).toMatch(/<button[^>]*aria-expanded="false"[^>]*>\+2<span[^>]*> 경로 더 보기<\/span>/);
  expect(controlledList(closed)).toContain('hidden=""></ul>');
  expect(closed).toContain("/api");
  expect(closed).toContain("upstream: api_pool");
  expect(closed).not.toMatch(/title=|data-truncate|\/missing|\/static/);
  expect(closed).not.toContain("Upstream 없음");

  disclosure.onClick!({} as never);
  const open = renderTargetCell(multi);
  expect(open).toContain('aria-expanded="true"');
  expect(open).not.toContain('hidden=""');
  const list = controlledList(open);
  expect(list).toMatch(/\/missing[\s\S]*\/static[\s\S]*proxy_pass: http:\/\/static.test/);
  expect(list).not.toContain("/api");
  expect(open).not.toContain("Upstream 없음");

  disclosure.onClick!({} as never);
  const closedAgain = renderTargetCell(multi);
  expect(closedAgain).toContain('aria-expanded="false"');
  expect(controlledList(closedAgain)).toContain('hidden=""></ul>');
});

it("shows the location that matches the list search", () => {
  disclosure.query = "  /STATIC  ";
  const cell = renderTargetCell(multi);
  expect(cell).toContain("/static");
  expect(cell).toContain('aria-expanded="false"');
  expect(cell).not.toContain("/api");
});

it("keeps query-selected targets and missing-upstream paths without the warning", () => {
  const server = row({
    targetLabel: "/gone → Upstream 없음 · /static → proxy_pass: http://static.test",
    targets: [
      { path: "/gone", label: "Upstream 없음", missingUpstream: true },
      { path: "/static", label: "proxy_pass: http://static.test" },
    ],
  });

  disclosure.query = "/static";
  const searched = renderTargetCell(server);
  expect(searched).toMatch(/>\/static<[\s\S]*proxy_pass: http:\/\/static.test[\s\S]*<\/button>/);
  expect(searched).not.toContain("Upstream 없음");
  expect(searched).not.toContain("/gone");

  disclosure.query = "";
  const cleared = renderTargetCell(server);
  expect(cleared).toMatch(/>\/gone<[\s\S]*<button/);
  expect(cleared).not.toContain("Upstream 없음");
});

it.each([
  row({}),
  row({ targets: [{ path: "/one", label: "upstream: app_pool" }], targetLabel: "/one → upstream: app_pool" }),
])("keeps the title and omits the disclosure for $targetLabel", (item) => {
  const cell = renderTargetCell(item);
  expect(cell).toContain(`title="${item.targetLabel}"`);
  expect(cell).toContain(item.targets[0]!.label);
  if (item.targets[0]!.path !== null) expect(cell).toContain(">/one<");
  expect(cell).not.toMatch(/<button|data-truncate/);
});

it("keeps the single missing-upstream path without a label or tooltip", () => {
  const cell = renderTargetCell(row({
    targets: [{ path: "/gone", label: "Upstream 없음", missingUpstream: true }],
    targetLabel: "/gone → Upstream 없음",
  }));
  expect(cell).toContain(">/gone<");
  expect(cell).not.toMatch(/Upstream 없음|title=|<button/);
});

it("shows projected upstream names without a missing-upstream badge in local and node lists", () => {
  for (const basePath of ["/reverse-proxy", "/nodes/n1/reverse-proxy"]) {
    const target = toServerRow(
      {
        id: "s1",
        serverName: "api.test",
        listen: 80,
        enabled: true,
        upstreamId: null,
        config: {
          locations: [
            { path: "/id", upstreamId: "up-api", upstreamName: "renamed_pool" },
            { path: "/missing", upstreamId: "foreign-id" },
          ],
        },
      },
      new Map(),
    );
    const html = renderToStaticMarkup(
      <ServerList
        {...props({
          basePath,
          write: null,
          data: { ...props().data, items: [row(target)] },
        })}
      />,
    );
    expect(html).toContain("upstream: renamed_pool");
    expect(html).not.toContain("Upstream 없음");
    expect(html).not.toContain("foreign-id");
  }
});

it("places supplied local family tabs below the PageHeader without changing node links", () => {
  const html = renderToStaticMarkup(
    <ServerList
      {...props()}
      navigation={
        <nav aria-label="프록시 구성">
          <a href="/reverse-proxy">서버</a>
        </nav>
      }
    />,
  );
  expect(html.indexOf('aria-label="프록시 구성"')).toBeGreaterThan(
    html.indexOf("</header>"),
  );
  expect(html).toContain('href="/nodes/n1/reverse-proxy/s1"');
});

it.each(["/reverse-proxy", "/nodes/n1/reverse-proxy"])("labels both stacked row controls on %s", (basePath) => {
  const html = renderToStaticMarkup(<ServerList {...props({ basePath })} />);
  const cells = [...html.matchAll(/<td\b[^>]*data-cell="action"[^>]*>[\s\S]*?<\/td>/g)].map(match => match[0]);
  expect(cells).toHaveLength(4);
  for (let index = 0; index < cells.length; index += 2) {
    expect(cells[index]).toContain('data-label="활성"');
    expect(cells[index]).toContain('role="switch"');
    expect(cells[index + 1]).toContain('data-label="작업"');
    expect(cells[index + 1]).toContain(`href="${basePath}/`);
  }
});
