import type {
  AdminUserListItem, MailRecipientRow, PendingUserView, SecretHealth,
  SecurityView, SmtpView, WebhookRow,
} from "@repo/contracts";
import { redirect } from "next/navigation";
import { API as BACKUP_API, type BackupSchema } from "@/app/admin/backups/backup-api";
import { apiRead } from "./api-client";
import { optionalApiResult } from "./optional-read";
import type { TokenApiList } from "./token-api";

function panelResult<T>(result: PromiseSettledResult<T>) {
  const value = optionalApiResult(result);
  if (typeof value === "string") redirect(value);
  return value;
}

export async function readAdminDashboard() {
  const base = "/api/ui/v1/admin";
  const [users, pending, tokens, security, backups, secrets, mail, webhooks, smtp] =
    await Promise.allSettled([
      apiRead<AdminUserListItem[]>(base + "/users").then((rows) => {
        const roles = { admin: 0, editor: 0, viewer: 0 };
        for (const { role } of rows) roles[role]++;
        return { count: rows.length, roles };
      }),
      apiRead<PendingUserView[]>(base + "/pending"),
      apiRead<TokenApiList>(base + "/tokens").then(({ tokens }) =>
        tokens.filter((token) => token.status === "active").length),
      apiRead<SecurityView>(base + "/security").then(({ gateways }) =>
        gateways.filter((gateway) => !gateway.revokedAt).length),
      apiRead<BackupSchema<"BackupList">>(BACKUP_API),
      apiRead<SecretHealth[]>(base + "/secrets").then((rows) =>
        rows.filter((row) => row.state === "sealed-broken").length),
      apiRead<MailRecipientRow[]>(base + "/notifications/mail").then((rows) => ({
        activeCount: rows.filter(({ enabled, events }) => enabled && events.length > 0).length,
        failures: rows.flatMap(({ id, label, address, lastAttemptAt, lastError }) =>
          lastAttemptAt && lastError
            ? [{ id, name: label ? `${label} <${address}>` : address, at: lastAttemptAt }]
            : []),
      })),
      apiRead<WebhookRow[]>(base + "/notifications/webhooks").then((rows) =>
        rows.flatMap(({ id, name, lastAttemptAt, lastError }) =>
          lastAttemptAt && lastError ? [{ id, name, at: lastAttemptAt }] : [])),
      apiRead<SmtpView>(base + "/settings/smtp").then(({ readiness }) =>
        readiness.reason ?? null),
    ]);
  return {
    users: panelResult(users),
    pending: panelResult(pending),
    activeTokens: panelResult(tokens),
    connectedGateways: panelResult(security),
    backups: panelResult(backups),
    brokenSecrets: panelResult(secrets),
    mail: panelResult(mail),
    failedWebhooks: panelResult(webhooks),
    smtp: panelResult(smtp),
  };
}

export type AdminDashboardVM = Awaited<ReturnType<typeof readAdminDashboard>>;
