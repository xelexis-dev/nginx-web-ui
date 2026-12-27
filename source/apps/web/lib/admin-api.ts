import type { SessionView } from "@repo/contracts";
import { redirect } from "next/navigation";
import { readPageApi } from "./api-page";

export type { AdminUserView, AdminUserListItem, PendingUserView, GatewayView, SecurityView } from "@repo/contracts";

/** The session for the panel's layout, which draws the refusal of another role itself. */
export async function readPanelSession(): Promise<SessionView> {
  const session = await readPageApi<SessionView>("/api/ui/v1/session");
  if ((session.user.requires2fa && !session.user.totpEnabled) || session.user.verificationRequired) redirect("/account/2fa");
  return session;
}

/** Presentation guard; every admin API independently rechecks the principal. */
export async function readAdminSession(): Promise<SessionView> {
  const session = await readPanelSession();
  if (session.user.role !== "admin") redirect("/login");
  return session;
}
