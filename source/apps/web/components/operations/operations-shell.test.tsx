import { SectionNav, ContextBar } from "@repo/ui";
import { expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { type ReactNode } from "react";
import { activeHref, ADMIN_CATEGORIES } from "@/app/(app)/nav-links";
import type { OperationsShellData } from "@/lib/operations-shell-data";
const state = vi.hoisted(() => ({
  pathname: "/nodes/node-1/logs",
  opened: JSON.stringify([
    "/nodes/node-1/logs",
    "node",
    "node-1",
    "admin",
    true,
    true,
    "editor",
  ]),
}));
const lifetime = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ usePathname: () => state.pathname }));
vi.mock("@/lib/result-notice", async (original) => ({
  ...await original<typeof import("@/lib/result-notice")>(),
  useResultNoticeLifetime: lifetime,
}));
vi.mock("react", async (original) => {
  const react = await original<typeof import("react")>();
  return {
    ...react,
    useState: (initial: unknown) =>
      initial === null ? [state.opened, () => {}] : react.useState(initial),
  };
});
vi.mock("@repo/ui", async (original) => {
  const ui = await original<typeof import("@repo/ui")>();
  return {
    ...ui,
    Modal: ({ open, children }: { open: boolean; children: ReactNode }) =>
      open ? <section role="dialog">{children}</section> : null,
  };
});
vi.mock("@/components/apply-dialog", () => ({
  ApplyDialog: ({
    target,
    targetLabel,
    open,
  }: {
    open: boolean;
    target: { kind: string; id?: string };
    targetLabel: string;
  }) =>
    open ? (
      <section role="dialog">
        <span data-review-target={target.kind === "node" ? target.id : "local"}>
          {targetLabel} 검토 내용
        </span>
      </section>
    ) : null,
}));
vi.mock("@/components/profile-menu", () => ({
  ProfileMenu: ({ adminConsole }: { adminConsole?: boolean }) => (
    <span data-admin-console={String(adminConsole === true)}>프로필</span>
  ),
}));
vi.mock("@/components/notifications/notification-bell", () => ({
  NotificationBell: () => null,
}));
vi.mock("@/components/notifications/toast-provider", () => ({
  ToastViewport: () => null,
}));
import { NodeErrorCard } from "@/components/node-error";
import { OperationsShell, type OperationsShellProps } from "./operations-shell";
const data: OperationsShellData = {
  available: true,
  serverTotal: 0,
  serverActive: 0,
  pendingCount: 2,
  pendingHasBaseline: true,
  pendingDiff: { servers: [], streams: [], upstreams: [], hasChanges: true },
  canApply: true,
  applyAction: {
    id: "node.applyNodeConfig",
    args: ["node-1", "/nodes/node-1/reverse-proxy"],
  },
};
function render(props: Partial<OperationsShellProps> = {}) {
  return renderToStaticMarkup(
    <OperationsShell
      role="editor"
      email="e@example.test"
      target={{ kind: "node", id: "node-1", name: "admin" }}
      data={data}
      {...props}
    >
      <h1>로그</h1>
    </OperationsShell>,
  );
}
it("opens a review only for the exact route, typed target and current permission snapshot", () => {
  state.pathname = "/nodes/node-1/logs";
  expect(render()).toContain('role="dialog"');
  expect(render()).toContain('data-review-target="node-1">admin 검토 내용');
  for (const props of [
    { target: { kind: "local" } },
    { target: { kind: "node", id: "node-2", name: "admin" } },
    { target: { kind: "node", id: "node-1", name: "renamed" } },
    { data: { available: false } },
    { data: { ...data, canApply: false } },
    { role: "viewer" },
    { role: "admin" },
  ] as Partial<OperationsShellProps>[]) {
    expect(render(props)).not.toContain('role="dialog"');
  }
  state.pathname = "/nodes/node-1/metrics";
  expect(render()).not.toContain('role="dialog"');
  state.pathname = "/nodes/node-1/logs";
});
it("hands the shown path to the rule that ends a result notice", () => {
  const original = state.pathname;
  try {
    state.pathname = "/admin/pending";
    lifetime.mockClear();
    render({ role: "admin", target: { kind: "local" } });
    expect(lifetime.mock.calls).toEqual([["/admin/pending"]]);
  } finally {
    state.pathname = original;
  }
});
it("keeps a global rail and typed node label, including reserved-looking names", () => {
  const html = render();
  expect(html).toContain('title="admin"');
  const rail = html.slice(html.indexOf("<aside"), html.indexOf("</aside>"));
  expect(rail).toContain('href="/nodes"');
  expect(rail).not.toContain("/nodes/node-1/");
  expect(rail).not.toContain('title="admin"');
});
it("exposes the rail control as an expansion of the sidebar", () => {
  const html = render();
  const sidebarId = html.match(/<aside[^>]* id="([^"]+)"/)?.[1];
  expect(sidebarId).toBeTruthy();
  const button = html.match(/<button[^>]* aria-label="메뉴 접기"[^>]*>/)?.[0];
  expect(button).toContain('aria-expanded="true"');
  expect(button).toContain(`aria-controls="${sidebarId}"`);
  expect(button).not.toContain("aria-pressed");
});
it("never hides unavailable or unknown-baseline state behind a zero count", () => {
  expect(render({ role: "viewer", data: { available: false } })).toContain(
    "조회할 수 없음",
  );
  expect(
    render({
      role: "viewer",
      data: { ...data, pendingCount: 0, pendingHasBaseline: false },
    }),
  ).toContain("적용 상태 확인 필요");
  expect(render({ role: "viewer" })).toContain("미적용 변경");
  expect(render({ role: "viewer" })).not.toContain("data-shell-apply");
});
it("says above a configuration page too that there is nothing to compare with", () => {
  const original = state.pathname;
  try {
    state.pathname = "/nodes/node-1/reverse-proxy";
    const band = (props: Partial<OperationsShellProps>) => render(props).match(/data-shell-pending.*?<\/p>/)?.[0] ?? "";
    expect(band({ data: { ...data, pendingCount: 12, pendingHasBaseline: false } })).toContain("<p>적용 상태 확인 필요 · 미적용 변경 12건</p>");
    expect(band({ data: { ...data, pendingCount: 12, pendingHasBaseline: true } })).toContain("<p>미적용 변경 12건</p>");
  } finally {
    state.pathname = original;
  }
});

it("section navigation keeps links and marks only the longest matching resource", () => {
  const html = renderToStaticMarkup(
    <SectionNav
      label="노드 메뉴"
      variant="tabs"
      currentPath="/nodes/a/reverse-proxy/upstreams/detail"
      items={[
        { href: "/nodes/a", label: "노드 요약" },
        { href: "/nodes/a/reverse-proxy", label: "리버스 프록시" },
        { href: "/nodes/a/reverse-proxy/upstreams", label: "Upstream" },
      ]}
    />,
  );
  expect(html.match(/aria-current="page"/g) ?? []).toHaveLength(1);
  expect(html).toMatch(
    /href="\/nodes\/a\/reverse-proxy\/upstreams"[^>]*aria-current="page"/,
  );
  expect(html).not.toContain('role="tab"');
});
it("offline context keeps the supplied status and one explicit exit without mutation actions", () => {
  const html = renderToStaticMarkup(
    <ContextBar name="admin" offline status={<span>연결할 수 없음</span>} />,
  );
  expect(html).toContain("원격 노드");
  expect(html).toContain("연결할 수 없음");
  expect(html).toContain('href="/nodes"');
  expect(html).not.toContain('href="/"');
  expect(html).toContain("노드에서 나가기");
  expect(html.match(/<a /g)).toHaveLength(1);
  expect(html).not.toContain("<button");
  expect(html).not.toContain("<select");
});

it("renders the server breadcrumb slot unchanged, without client name replacement", () => {
  const html = render({
    crumbs: (
      <nav aria-label="경로">
        <ol>
          <li title="server-from-slot" aria-current="page">
            server-from-slot
          </li>
        </ol>
      </nav>
    ),
  });
  expect(html).toContain('title="server-from-slot"');
  expect(html).not.toContain('title="admin"');
  expect(html.match(/aria-label="경로"/g)).toHaveLength(1);
});
it.each([
  "/reverse-proxy",
  "/stream/tcp/edit",
  "/certificates/new",
  "/nodes/node-1/reverse-proxy/s/edit",
])("shows the pending strip on configuration page %s", (path) => {
  state.pathname = path;
  expect(render()).toContain("변경 내용 보기");
  state.pathname = "/nodes/node-1/logs";
});
it.each([
  "/",
  "/logs",
  "/admin/settings/general",
  "/reverse-proxy-extra",
  "/nodes/node-2/reverse-proxy",
])(
  "keeps the pending strip off nonconfiguration/mismatched-target page %s",
  (path) => {
    state.pathname = path;
    expect(render()).not.toContain("변경 내용 보기");
    state.pathname = "/nodes/node-1/logs";
  },
);
it("keeps account controls out of the rail and supplies the Apply marker only to writers", () => {
  const html = render();
  const rail = html.slice(html.indexOf("<aside"), html.indexOf("</aside>"));
  expect(rail).not.toContain("프로필");
  expect(html).toContain("data-shell-apply");
  expect(render({ role: "viewer" })).not.toContain("data-shell-apply");
});

it.each([
  ["changes to apply", { pendingCount: 2, pendingHasBaseline: true }, true],
  ["changes and an unknown baseline", { pendingCount: 2, pendingHasBaseline: false }, true],
  ["no changes but an unknown baseline", { pendingCount: 0, pendingHasBaseline: false }, true],
  ["everything applied", { pendingCount: 0, pendingHasBaseline: true }, false],
] as const)("offers Apply only when something can be applied: %s", (_name, pending, offered) => {
  expect(render({ data: { ...data, ...pending } }).includes("data-shell-apply")).toBe(offered);
  expect(render({ role: "viewer", data: { ...data, ...pending } })).not.toContain("data-shell-apply");
});

it("preserves admin's no-snapshot top bar without Apply or pending counts", () => {
  state.pathname = "/admin/settings/general";
  const html = render({
    role: "admin",
    target: { kind: "local" },
    data: undefined,
  });
  expect(html).not.toContain("data-shell-apply");
  expect(html).not.toContain('aria-label="미적용 변경');
  expect(html).not.toContain("모두 적용됨");
  state.pathname = "/nodes/node-1/logs";
});
it.each(["admin", "editor", "viewer"] as const)("keeps the admin navigation out of the main rail for %s", (role) => {
  const html = render({ role });
  const rail = html.slice(html.indexOf("<aside"), html.indexOf("</aside>"));
  expect(rail).not.toContain('href="/admin"');
});

it("uses a success all-applied indicator in the shell", () => {
  const html = render({ data: { ...data, pendingCount: 0 } });
  // A-25: the StatusBadge (13/20, success dot), not a hand-made 12px span.
  expect(html).toMatch(
    /<span role="status" class="[^"]*badge[^"]*" data-tone="success" data-size="sm"[^>]*><span[^>]*aria-hidden="true"><\/span><span class="[^"]*stateText[^"]*">모두 적용됨<\/span><\/span>/,
  );
});

it.each([
  ["/admin", "대시보드"],
  ["/admin/users/operator", "사용자"],
  ["/admin/backups/keys/key-id", "백업"],
  ["/admin/unknown", null],
])("renders the admin-only menu and longest match at %s", (pathname, active) => {
  const original = state.pathname;
  try {
    state.pathname = pathname;
    if (pathname === "/admin") expect(activeHref(pathname, ADMIN_CATEGORIES)).toBe("/admin");
    if (!active) expect(activeHref(pathname, ADMIN_CATEGORIES)).toBeNull();
    const html = render({ role: "admin", target: { kind: "local" }, data: undefined, notifications: false });
    const rail = html.slice(html.indexOf("<aside"), html.indexOf("</aside>"));
    expect(rail).toContain("관리자 패널 나가기");
    expect(rail).not.toContain(">개요</span>");
    expect(rail).toContain("사이트 설정");
    expect(rail).toContain(">대시보드</span>");
    const current = rail.match(/<a[^>]*aria-current="page"[^>]*>.*?<\/a>/)?.[0];
    if (active) expect(current).toContain(`>${active}</span>`);
    else expect(current).toBeUndefined();
    expect(html).toContain('href="/admin">관리자 패널</a>');
    expect(html).not.toContain("관리자 설정");
  } finally {
    state.pathname = original;
  }
});

it.each([["/admin", true], ["/reverse-proxy", false]] as const)(
  "sets the profile menu's admin console state at %s",
  (pathname, adminConsole) => {
    const original = state.pathname;
    try {
      state.pathname = pathname;
      const html = render({ role: "admin", target: { kind: "local" } });
      expect(html).toContain(`data-admin-console="${adminConsole}">프로필`);
    } finally {
      state.pathname = original;
    }
  },
);

it.each(["editor", "viewer"] as const)("shows %s the ordinary menu at an admin address", (role) => {
  const original = state.pathname;
  try {
    state.pathname = "/admin/users";
    const html = render({ role, target: { kind: "local" } });
    const rail = html.slice(html.indexOf("<aside"), html.indexOf("</aside>"));
    expect(rail).not.toContain("관리자 패널 나가기");
    expect(rail).not.toContain('href="/admin');
    expect(rail).toContain('href="/reverse-proxy"');
    expect(rail).not.toContain('aria-current="page"');
    expect(html).toContain('data-admin-console="false">프로필');
  } finally {
    state.pathname = original;
  }
});

it.each(["admin", "editor", "viewer"] as const)("names the menu's place for the address of a node that is gone (%s)", (role) => {
  const original = state.pathname;
  try {
    state.pathname = "/nodes/gone/reverse-proxy";
    const html = render({ role, target: { kind: "local" } });
    const crumbs = html.match(/<nav aria-label="경로">(.*?)<\/nav>/)![1]!;
    expect([...crumbs.matchAll(/<li[^>]*>([^<]+)<\/li>/g)].map((match) => match[1])).toEqual(["운영", "노드"]);
  } finally {
    state.pathname = original;
  }
});

it("tells the cards inside it who is reading", () => {
  const card = (role: OperationsShellProps["role"]) => renderToStaticMarkup(
    <OperationsShell role={role} email="e@example.test" target={{ kind: "node", id: "node-1", name: "admin" }} data={{ available: false }}>
      <NodeErrorCard nodeId="node-1" retryHref="/nodes/node-1" listHref="/nodes" failure={{ kind: "unauthorized", message: "끊김" }} />
    </OperationsShell>,
  );
  expect(card("admin")).toMatch(/<a[^>]*href="\/nodes\/node-1\/edit"[^>]*>연결 설정<\/a>/);
  for (const role of ["editor", "viewer"] as const) {
    expect(card(role)).toContain(">노드 목록으로</a>");
    expect(card(role)).not.toContain("/nodes/node-1/edit");
  }
});
