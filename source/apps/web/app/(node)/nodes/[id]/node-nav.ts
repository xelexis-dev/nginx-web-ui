import type { Role } from "@repo/contracts";
import { PROXY_RESOURCES, type NavCategory } from "../../../(app)/nav-links";

/** Existing node sections; the proxy resources share the local resource list. */
export function nodeNavCategories(nodeId: string, role: Role): NavCategory[] {
  const base = `/nodes/${nodeId}`;
  const categories: NavCategory[] = [
    {
      id: "overview",
      label: "개요",
      items: [{ href: base, label: "노드 요약" }],
    },
    // Same three resources as the gateway side menu (nav-links.ts NAV_CATEGORIES):
    // Upstreams is reached through the reverse proxy's own 서버 | Upstreams row.
    {
      id: "proxy",
      label: "프록시",
      items: [PROXY_RESOURCES[0]!, PROXY_RESOURCES[2]!, PROXY_RESOURCES[3]!].map((item) => ({
        ...item,
        href: base + item.href,
      })),
    },
    // Node sections keep their established order, independently of the global rail groups.
    {
      id: "monitoring",
      label: "모니터링",
      items: [
        { href: `${base}/metrics`, label: "접속 지표" },
        { href: `${base}/logs`, label: "로그" },
        { href: `${base}/audit`, label: "감사 로그" },
        { href: `${base}/history`, label: "적용 이력" },
      ],
    },
    {
      id: "settings",
      label: "설정",
      items: [{ href: `${base}/edit`, label: "연결 설정", adminOnly: true }],
    },
  ];
  return categories
    .map((group) => ({ ...group, items: group.items.filter((item) => !item.adminOnly || role === "admin") }))
    .filter((group) => group.items.length);
}
