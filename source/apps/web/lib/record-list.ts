import { ADMIN_CATEGORIES, NAV_CATEGORIES, PROXY_RESOURCES, type NavItem } from "@/app/(app)/nav-links";

/** Names of the account tabs: these two lists have no place of their own in the menu. */
const ACCOUNT_LISTS: NavItem[] = [
  { href: "/account/tokens", label: "액세스 토큰" },
  { href: "/account/passkeys", label: "패스키" },
];

/** The lists whose entries have an address of their own. The names come from the menu. */
const RECORD_LISTS = [
  "/reverse-proxy", "/reverse-proxy/upstreams", "/stream", "/certificates", "/history", "/audit", "/nodes",
  "/account/tokens", "/account/passkeys",
  "/admin/users", "/admin/oauth", "/admin/tokens", "/admin/notifications/mail", "/admin/notifications/webhooks", "/admin/backups",
].map((href) => {
  const item = [...PROXY_RESOURCES, ...ACCOUNT_LISTS, ...[...NAV_CATEGORIES, ...ADMIN_CATEGORIES].flatMap((group) => group.items)]
    .find((named) => named.href === href);
  if (!item) throw new Error(`No menu name for ${href}`);
  return { href, label: item.label };
});

/** The list that an address inside it belongs to; nothing for the list itself and for any other address. */
export function recordList(pathname: string): { href: string; label: string } | undefined {
  return RECORD_LISTS
    .filter(({ href }) => pathname.startsWith(`${href}/`))
    .sort((a, b) => b.href.length - a.href.length)[0];
}

export function inAdminPanel(pathname: string): boolean {
  return pathname === "/admin" || pathname.startsWith("/admin/");
}
