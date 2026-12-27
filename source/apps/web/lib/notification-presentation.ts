export type NotificationSeverity = "info" | "success" | "warning" | "error";

/** The address a notification opens for this person: none where only an admin may go. */
export function notificationLink(link: string | null, admin: boolean): string | null {
  return !admin && link?.startsWith("/admin/") ? null : link;
}

/** The name of the screen a notification opens, from the addresses the API writes; none for any other address. */
export function notificationLinkLabel(link: string | null): string | undefined {
  if (link?.startsWith("/certificates/")) return "인증서 상세";
  if (link === "/reverse-proxy") return "리버스 프록시 목록";
  if (link === "/admin/backups") return "백업 목록";
  return undefined;
}
