import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { RefusedView } from "./refused-view";
const address = vi.hoisted(() => ({ path: "/" }));
vi.mock("next/navigation", () => ({ usePathname: () => address.path }));

it.each([
  ["/reverse-proxy/new", "목록으로 돌아가기", "/reverse-proxy"],
  ["/reverse-proxy/upstreams/new", "목록으로 돌아가기", "/reverse-proxy/upstreams"],
  ["/stream/s/edit", "목록으로 돌아가기", "/stream"],
  ["/certificates/new", "목록으로 돌아가기", "/certificates"],
  ["/nodes/new", "목록으로 돌아가기", "/nodes"],
  ["/nodes/n/edit", "목록으로 돌아가기", "/nodes"],
  // No list of the panel would open for this role.
  ["/admin", "개요로 가기", "/"],
  ["/admin/users/u/edit", "개요로 가기", "/"],
])("says at %s that the role may not open it, with one way out", (path, label, href) => {
  address.path = path;
  const html = renderToStaticMarkup(<RefusedView />);
  expect(html).toContain("이 작업을 수행할 권한이 없습니다");
  expect(html).toContain('role="status"');
  expect([...html.matchAll(/<a[^>]*href="([^"]+)"[^>]*>([^<]+)<\/a>/g)].map((match) => [match[2], match[1]])).toEqual([[label, href]]);
});
