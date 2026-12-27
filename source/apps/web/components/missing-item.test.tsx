import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { Role } from "@repo/contracts";
import { AccountTabs } from "@/components/operations/account-tabs";
import { ShellRole } from "@/components/operations/shell-role";
import AppNotFound from "@/app/(app)/not-found";
import AdminNotFound from "@/app/admin/not-found";
const address = vi.hoisted(() => ({ path: "/" }));
vi.mock("next/navigation", () => ({ usePathname: () => address.path }));

function links(path: string, Screen = path.startsWith("/admin") ? AdminNotFound : AppNotFound, role: Role = "admin") {
  address.path = path;
  const html = renderToStaticMarkup(<ShellRole.Provider value={role}><Screen /></ShellRole.Provider>);
  expect(html).toContain("찾는 항목이 없습니다");
  return [...html.matchAll(/<a[^>]*href="([^"]+)"[^>]*>([^<]+)<\/a>/g)].map((match) => [match[2], match[1]]);
}
const home = ["개요로 가기", "/"], dashboard = ["대시보드로 가기", "/admin"];

it.each([
  ["/reverse-proxy/x", "리버스 프록시", "/reverse-proxy"],
  ["/reverse-proxy/x/edit", "리버스 프록시", "/reverse-proxy"],
  ["/reverse-proxy/upstreams/x", "Upstream", "/reverse-proxy/upstreams"],
  ["/stream/x", "Stream", "/stream"],
  ["/certificates/x", "인증서", "/certificates"],
  ["/history/x", "적용 이력", "/history"],
  ["/audit/x", "감사 로그", "/audit"],
  ["/nodes/x", "노드", "/nodes"],
  ["/account/tokens/x", "액세스 토큰", "/account/tokens"],
  ["/account/passkeys/x", "패스키", "/account/passkeys"],
])("offers the way home and one list for %s", (path, label, href) => {
  expect(links(path)).toEqual([home, [label, href]]);
});

it.each([
  ["/admin/users/x", "사용자", "/admin/users"],
  ["/admin/oauth/x", "OAuth 로그인", "/admin/oauth"],
  ["/admin/tokens/x", "서버 토큰", "/admin/tokens"],
  ["/admin/notifications/mail/x", "메일", "/admin/notifications/mail"],
  ["/admin/notifications/webhooks/x", "Webhook", "/admin/notifications/webhooks"],
  ["/admin/backups/x", "백업", "/admin/backups"],
  ["/admin/backups/keys/x", "백업", "/admin/backups"],
])("offers the dashboard and one list for %s", (path, label, href) => {
  expect(links(path)).toEqual([dashboard, [label, href]]);
});

it("offers only the way home for an address that belongs to no list", () => {
  for (const path of ["/nothing", "/streams/x", "/account/nothing", "/metrics/x"]) expect(links(path)).toEqual([home]);
  // The router answers an unknown admin address with the gateway's file.
  for (const Screen of [AdminNotFound, AppNotFound]) expect(links("/admin/nothing", Screen)).toEqual([dashboard]);
});

it.each(["editor", "viewer"] as const)("offers %s at an unknown admin address only what this role may open", (role) => {
  // The router answers these with the gateway's file, in the gateway's shell.
  for (const path of ["/admin/nothing", "/admin/users/u/nothing"]) expect(links(path, AppNotFound, role)).toEqual([home]);
  // Everywhere else the list is open to every role.
  expect(links("/stream/x", AppNotFound, role)).toEqual([home, ["Stream", "/stream"]]);
});

it("names the account lists as their tabs do", () => {
  const tabs = renderToStaticMarkup(<AccountTabs currentPath="/account" hasProviders />);
  for (const [label, href] of [links("/account/tokens/x")[1]!, links("/account/passkeys/x")[1]!])
    expect(tabs).toMatch(new RegExp(`href="${href}"[^>]*>(?:<[^>]+>)*${label}<`));
});
