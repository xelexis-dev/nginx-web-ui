import { FormStack } from "@repo/ui";
// Real admin views/forms; API loading stays in the production route adapters.
import type { Meta, StoryObj } from "@storybook/react-vite";
import { PageHeader, Select, buttonClassName } from "@repo/ui";
import Link from "next/link";
import { DEFAULT_EVENT_TYPES } from "@repo/presentation/webhook";
import { AdminDashboard } from "@/components/admin/admin-dashboard";
import type { AdminDashboardVM } from "@/lib/admin-dashboard-read";
import { ApiForm, ApiFormButton, ApiFormGroup, ApiFormIconButton } from "@/components/api-form";
import layout from "@/components/page-layout.module.css";
import { userName } from "@/lib/user-name";
import { UserList } from "@/app/admin/users/user-list";
import { UserDetailView } from "@/app/admin/users/user-detail";
import { AdminTwoFactor } from "@/app/admin/users/admin-two-factor";
import { AdminPasskeys } from "@/components/passkeys/admin-passkeys";
import { passkeyListView } from "@/lib/passkey-api";
import { UserDetailActions } from "@/app/admin/users/[id]/detail-actions";
import { UserForm } from "@/app/admin/users/user-form";
import { EditUserForms } from "@/app/admin/users/[id]/edit/edit-user-forms";
import { PendingListView } from "@/app/admin/pending/pending-list";
import pendingStyles from "@/app/admin/pending/pending.module.css";
import oauthStyles from "@/app/admin/oauth/oauth.module.css";
import { SecurityForm } from "@/app/admin/security/security-form";
import { ConnectedGateways } from "@/app/admin/security/connected-gateways";
import { ProviderListView } from "@/app/admin/oauth/provider-list";
import {
  ProviderDetailView,
  ProviderDetailActions,
} from "@/app/admin/oauth/provider-detail";
import { ProviderForm } from "@/app/admin/oauth/provider-form";
import { ServerTokensView } from "@/app/(app)/account/tokens/token-list";
import { TokenDetail } from "@/app/(app)/account/tokens/token-detail";
import { TokenForm } from "@/app/(app)/account/tokens/token-form";
import {
  SecretsHealthView,
  type SecretRow,
} from "@/app/admin/secrets/secrets-health";
import { RecipientListView } from "@/app/admin/notifications/mail/recipient-list";
import { RecipientDetailView } from "@/app/admin/notifications/mail/recipient-detail";
import { MailRecipientDetailActions } from "@/app/admin/notifications/mail/[id]/detail-actions";
import { MailRecipientForm } from "@/app/admin/notifications/mail/recipient-form";
import { WebhookListView } from "@/app/admin/notifications/webhooks/webhook-list";
import { WebhookDetailView } from "@/app/admin/notifications/webhooks/webhook-detail";
import { WebhookDetailActions } from "@/app/admin/notifications/webhooks/[id]/detail-actions";
import { WebhookForm } from "@/app/admin/notifications/webhooks/webhook-form";
import { BaseUrlForm } from "@/app/admin/settings/general/base-url-form";
import { MetricsForm } from "@/app/admin/settings/general/metrics-form";
import { RetentionForm } from "@/app/admin/settings/general/retention-form";
import { RETENTION } from "./fixtures";
import { SmtpForm } from "@/app/admin/settings/smtp/smtp-form";
import { productFrame, productViewports } from "./frame";

const user = {
  id: "operator",
  email: "operator@example.test",
  displayName: null,
  role: "admin" as const,
  enabled: true,
  approved: true,
  hasPassword: true, totpEnabled: false,
  lastSeenAt: null,
  createdAt: "2026-10-01T05:00:00Z",
};
const userPasskeys = passkeyListView({
  availability: { available: true, reason: null },
  currentOrigin: "https://nginx.example.test",
  hasPassword: true,
  canRemove: true,
  passkeys: [],
});
const provider = {
  id: "company",
  name: "회사 로그인",
  issuer: "https://identity.example.test",
  clientId: "nginx-web-ui",
  scope: "openid email profile",
  enabled: true,
  sortOrder: 0,
  linkedUsers: 3,
  callbackUrl: "https://nginx.example.test/api/auth/callback/company",
};
const recipient = {
  id: "operations",
  label: "운영팀",
  address: "operators@example.test",
  enabled: true,
  events: ["cert.failed"],
  lastAttemptAt: "2026-10-01T05:00:00Z",
  lastSuccessAt: "2026-10-01T05:00:00Z",
  lastError: null,
};
const webhook = {
  id: "operations",
  name: "운영 알림",
  enabled: true,
  format: "generic" as const,
  events: ["cert.failed"],
  lastAttemptAt: null,
  lastSuccessAt: null,
  lastStatus: null,
  lastError: null,
  bodyTemplate: null,
  maskedUrl: "https://hooks.example.test/******",
  headerNames: ["Authorization"],
  openError: null,
};
const webhookEditRevision = "operations:1764486840000000";
const token = {
  id: "gateway",
  name: "운영 게이트웨이",
  masked: "nwui_••••••••a12b",
  scopes: ["node:pair"],
  status: "active" as const,
  createdAt: "2026-10-01T05:00:00Z",
  lastUsedAt: null,
  expiresAt: null,
  revokedAt: null,
  revoked: false,
};
const certificateRecovery = "인증서를 다시 발급하거나, 보관하던 개인키로 다시 가져오세요.";
const secrets: SecretRow[] = [
  {
    group: "OAuth 로그인",
    label: provider.name,
    state: "sealed-ok",
    recovery: "공급자 수정 화면에서 클라이언트 비밀키를 다시 입력하세요.",
    href: "/admin/oauth/company/edit",
  },
  {
    group: "메일(SMTP)",
    label: "smtp.example.test",
    state: "plaintext",
    recovery: "SMTP 설정에서 비밀번호를 다시 입력하세요.",
    href: "/admin/settings/smtp",
  },
  {
    group: "인증서",
    label: "api.example.test, files.example.test",
    state: "sealed-ok",
    recovery: certificateRecovery,
    href: "/certificates/api",
  },
  {
    group: "Cloudflare 토큰",
    label: "dns.example.test",
    state: "sealed-broken",
    recovery: "인증서 수정 화면에서 Cloudflare 토큰을 다시 입력하세요.",
    href: "/certificates/dns",
  },
  {
    group: "인증서",
    label: "files.example.test, static.example.test",
    state: "sealed-ok",
    recovery: certificateRecovery,
    href: "/certificates/static",
  },
  {
    group: "인증서",
    label: "dns.example.test",
    state: "sealed-broken",
    recovery: certificateRecovery,
    href: "/certificates/dns",
  },
];
const dashboard: AdminDashboardVM = {
  users: { ok: true, data: { count: 6, roles: { admin: 1, editor: 3, viewer: 2 } } },
  pending: { ok: true, data: [
    { id: "park", displayName: "박서연", email: "park@example.test", provider: "Google", createdAt: "2026-12-17T00:12:00Z" },
    { id: "lee", displayName: null, email: "lee@example.test", provider: "GitHub", createdAt: "2026-12-16T09:40:00Z" },
  ] },
  activeTokens: { ok: true, data: 3 },
  connectedGateways: { ok: true, data: 2 },
  backups: { ok: true, data: {
    archives: [], keys: [], requests: [],
    storage: { code: null, freeBytes: null, requiredBytes: null },
    settings: {
      enabled: true, restoreScheduleConfirmationRequired: false, localTime: "03:00", keepScheduled: 7, timeZone: "Asia/Seoul",
      location: "/var/lib/nginx-web-ui/backups", stale: false, lastResult: "verified",
      lastSuccessAt: "2026-12-16T18:00:00Z", nextRunAt: "2026-12-17T18:00:00Z", retryAt: null,
    },
  } },
  brokenSecrets: { ok: true, data: 1 },
  mail: { ok: true, data: { activeCount: 0, failures: [] } },
  failedWebhooks: { ok: true, data: [{ id: "operations", name: "ops-alert", at: "2026-12-17T01:42:00Z" }] },
  smtp: { ok: true, data: null },
};
const pages = {
  dashboard: ["/admin", "대시보드"],
  users: ["/admin/users", "사용자"],
  user: ["/admin/users/operator", "사용자 상세"],
  userEdit: ["/admin/users/operator/edit", "사용자 수정"],
  userNew: ["/admin/users/new", "새 사용자"],
  pending: ["/admin/pending", "승인 대기"],
  security: ["/admin/security", "보안"],
  oauth: ["/admin/oauth", "OAuth 로그인"],
  provider: ["/admin/oauth/company", "회사 로그인"],
  providerEdit: ["/admin/oauth/company/edit", "공급자 수정"],
  providerNew: ["/admin/oauth/new", "새 공급자"],
  tokens: ["/admin/tokens", "서버 토큰"],
  token: ["/admin/tokens/gateway", "서버 토큰 상세"],
  tokenNew: ["/admin/tokens/new", "새 서버 토큰"],
  secrets: ["/admin/secrets", "저장된 비밀값"],
  mail: ["/admin/notifications/mail", "메일"],
  recipient: ["/admin/notifications/mail/operations", "운영팀"],
  recipientEdit: ["/admin/notifications/mail/operations/edit", "메일 수신처 수정"],
  recipientNew: ["/admin/notifications/mail/new", "새 메일 수신처"],
  webhooks: ["/admin/notifications/webhooks", "Webhook"],
  webhook: ["/admin/notifications/webhooks/operations", "운영 알림"],
  webhookEdit: [
    "/admin/notifications/webhooks/operations/edit",
    "Webhook 수정",
  ],
  webhookNew: ["/admin/notifications/webhooks/new", "새 Webhook"],
  general: ["/admin/settings/general", "일반"],
  smtp: ["/admin/settings/smtp", "SMTP 설정"],
} as const;
function AdminPage({ kind }: { kind: keyof typeof pages }) {
  switch (kind) {
    case "dashboard":
      return <AdminDashboard vm={dashboard} />;
    case "users":
      return (
        <UserList
          selfUserId={user.id}
          items={[
            {
              ...user,
              displayName: "운영 관리자",
              methods: "비밀번호 · 회사 로그인",
            },
            {
              ...user,
              id: "editor",
              email: "editor@example.test",
              displayName: null,
              role: "editor",
              methods: "비밀번호",
            },
          ]}
        />
      );
    case "user":
      return (
        <UserDetailView
          user={user}
          isSelf
          twoFactor={<AdminTwoFactor user={user} isSelf canReset passkeyCount={0} />}
          passkeys={<AdminPasskeys data={userPasskeys} isSelf userId={user.id} email={user.email} />}
          detailActions={<UserDetailActions targetName={user.email} id={user.id} isSelf enabled />}
        />
      );
    case "pending":
      return (
        <ApiFormGroup>
          <PendingListView
            pending={[
              {
                id: "pending",
                email: "new@example.test",
                displayName: "신규 사용자",
                provider: provider.name,
                createdAt: user.createdAt,
              },
            ]}
            approvalForm={(u) => (
              <ApiForm focusErrors
                action={{ id: "admin.pending.approve", args: [] }}
                id={`approve-${u.id}`}
                className={`${oauthStyles.actions} ${pendingStyles.approval}`}
              >
                <input type="hidden" name="id" value={u.id} />
                <Select
                  size="sm"
                  name="role"
                  defaultValue="viewer"
                  options={[
                    { value: "viewer", label: "viewer" },
                    { value: "editor", label: "editor" },
                    { value: "admin", label: "admin" },
                  ]}
                  aria-label="승인할 역할"
                />
              </ApiForm>
            )}
            rejectionForm={(u) => (
              <ApiForm action={{ id: "admin.pending.reject", args: [] }} id={`reject-${u.id}`}>
                <input type="hidden" name="id" value={u.id} />
                <ApiFormIconButton
                  size="sm"
                  lockedBy={`approve-${u.id}`}
                  variant="secondary"
                  icon="close"
                  label={`${userName(u)} 거절`}
                  pendingLabel={`${userName(u)} 거절 중`}
                  shownName="거절"
                />
              </ApiForm>
            )}
          />
        </ApiFormGroup>
      );
    case "oauth":
      return (
        <ProviderListView
          providers={[provider]}
          toggleForm={(p) => (
            <ApiForm action={{ id: "admin.oauth.toggle", args: [] }}>
              <input type="hidden" name="id" value={p.id} />
              <ApiFormButton size="sm" variant="secondary" pendingLabel={p.enabled ? "중지 중…" : "시작 중…"}>
                {p.enabled ? "사용 중지" : "사용 시작"}
              </ApiFormButton>
            </ApiForm>
          )}
        />
      );
    case "provider":
      return (
        <ProviderDetailView
          provider={provider}
          deleteForm={<ProviderDetailActions id={provider.id} targetName={provider.name} linkedUsers={provider.linkedUsers} />}
        />
      );
    case "secrets":
      return (
        <SecretsHealthView
          rows={secrets}
          broken={secrets.filter((row) => row.state === "sealed-broken")}
          plaintext={secrets.filter((row) => row.state === "plaintext")}
        />
      );
    case "mail":
      return (
        <RecipientListView
          recipients={[recipient]}
          mailer={{ ok: true, message: "준비됨" }}
        />
      );
    case "recipient":
      return (
        <RecipientDetailView
          recipient={recipient}
          events={recipient.events}
          detailActions={
            <MailRecipientDetailActions
              id={recipient.id}
              address={recipient.address}
            />
          }
        />
      );
    case "webhooks":
      return <WebhookListView targets={[webhook]} />;
    case "webhook":
      return (
        <WebhookDetailView
          target={webhook}
          maskedUrl={webhook.maskedUrl}
          headerNames={webhook.headerNames}
          events={webhook.events}
          detailActions={
            <WebhookDetailActions
              targetName={webhook.name}
              id={webhook.id}
              editRevision={webhookEditRevision}
              format={webhook.format}
              bodyTemplate={webhook.bodyTemplate}
            />
          }
        />
      );
  }
  const isForm = kind !== "tokens" && kind !== "token";
  const content = (
    <>
      {kind === "userNew" && <UserForm />}
      {kind === "userEdit" && (
        <EditUserForms
          id={user.id}
          currentRole={user.role}
          hasPassword
        />
      )}
      {kind === "security" && (
        <>
          <SecurityForm requireAdmin requireUser={false} requireOauth={false} />
          <ConnectedGateways
            rows={[
              {
                id: "gateway",
                name: "운영 게이트웨이",
                role: "editor",
                createdAt: user.createdAt,
                lastUsedAt: user.createdAt,
                lastUsedIp: "192.0.2.10",
                revokedAt: null,
              },
            ]}
          />
        </>
      )}
      {kind === "providerNew" && <ProviderForm mode="create" appUrl="https://nginx.example.test" />}
      {kind === "providerEdit" && (
        <ProviderForm
          mode="edit"
          callbackUrl={provider.callbackUrl}
          defaults={provider}
        />
      )}
      {kind === "tokens" && <ServerTokensView rows={[token]} />}
      {kind === "token" && (
        <TokenDetail
          view={token}
          basePath="/admin/tokens"
          revoke={{ id: "admin.tokens.revoke", args: [] }}
        />
      )}
      {kind === "tokenNew" && (
        <TokenForm
          hasPassword
          kind="server"
          scopes={["node:pair"]}
          action={{ id: "admin.tokens.issue", args: [] }}
          basePath="/admin/tokens"
        />
      )}
      {kind === "recipientNew" && (
        <MailRecipientForm
          mode="create"
          smtpReady
          defaults={{
            label: "",
            address: "",
            enabled: true,
            events: [...DEFAULT_EVENT_TYPES],
          }}
        />
      )}
      {kind === "recipientEdit" && (
        <MailRecipientForm mode="edit" smtpReady defaults={recipient} />
      )}
      {kind === "webhookNew" && (
        <WebhookForm
          mode="create"
          defaults={{
            name: "",
            enabled: true,
            format: "generic",
            events: [...DEFAULT_EVENT_TYPES],
            bodyTemplate: "",
          }}
        />
      )}
      {kind === "webhookEdit" && (
        <WebhookForm
          mode="edit"
          maskedUrl={webhook.maskedUrl}
          storedHeaderNames={webhook.headerNames}
          defaults={{ ...webhook, editRevision: webhookEditRevision, bodyTemplate: "" }}
        />
      )}
      {kind === "general" && (
        <>
          <BaseUrlForm defaultValue="https://nginx.example.test" />
          <MetricsForm
            defaultRetentionDays="30"
            defaultExcludedHosts="localhost"
          />
          <RetentionForm values={RETENTION} />
        </>
      )}
      {kind === "smtp" && (
        <SmtpForm
          hasStoredPassword
          defaults={{
            enabled: true,
            host: "smtp.example.test",
            port: 587,
            secure: false,
            username: "notifications@example.test",
            fromEmail: "notifications@example.test",
            fromName: "nginx-web-ui",
            rejectUnauthorized: true,
          }}
        />
      )}
    </>
  );
  if (kind === "tokens" || kind === "token") return content;
  return (
    <section className={layout.page}>
      <PageHeader
        title={pages[kind][1]}
        description={
          kind === "userEdit" ? (
            user.email
          ) : kind === "providerEdit" ? (
            provider.name
          ) : kind === "recipientEdit" ? (
            recipient.address
          ) : kind === "webhookEdit" ? (
            webhook.name
          ) : kind === "smtp" ? (
            <>
              받을 사람은{" "}
              <Link href="/admin/notifications/mail">알림 → 메일</Link>에서
              정합니다.
            </>
          ) : undefined
        }

        actions={
          kind === "providerNew" || kind === "providerEdit" ? (
            <Link
              href={
                kind === "providerNew"
                  ? "/admin/oauth"
                  : `/admin/oauth/${provider.id}`
              }
              className={buttonClassName({ variant: "secondary" })}
            >
              {kind === "providerNew" ? "목록으로" : "상세로"}
            </Link>
          ) : undefined
        }
      />
      {isForm ? (
        <FormStack>
          {content}
        </FormStack>
      ) : (
        <div className={layout.section}>{content}</div>
      )}
    </section>
  );
}
const meta = {
  id: "product-ui-impl-admin",
  title: "Product/UI Impl/Administration",
  component: AdminPage,
  tags: ["!autodocs"],
  parameters: { layout: "fullscreen", viewport: { options: productViewports } },
  decorators: [
    productFrame((args) => {
      const page = pages[args.kind as keyof typeof pages] ?? pages.users;
      return { path: page[0], label: page[1], role: "admin" };
    }),
  ],
  args: { kind: "users" },
} satisfies Meta<typeof AdminPage>;
export default meta;
type Story = StoryObj<typeof meta>;
export const Dashboard: Story = { args: { kind: "dashboard" } };
export const Users: Story = { args: { kind: "users" } };
export const User: Story = { args: { kind: "user" } };
export const UserEdit: Story = { args: { kind: "userEdit" } };
export const UserNew: Story = { args: { kind: "userNew" } };
export const Pending: Story = { args: { kind: "pending" } };
export const Security: Story = { args: { kind: "security" } };
export const Oauth: Story = { args: { kind: "oauth" } };
export const Provider: Story = { args: { kind: "provider" } };
export const ProviderEdit: Story = { args: { kind: "providerEdit" } };
export const ProviderNew: Story = { args: { kind: "providerNew" } };
export const Tokens: Story = { args: { kind: "tokens" } };
export const Token: Story = { args: { kind: "token" } };
export const TokenNew: Story = { args: { kind: "tokenNew" } };
export const Secrets: Story = { args: { kind: "secrets" } };
export const Mail: Story = { args: { kind: "mail" } };
export const Recipient: Story = { args: { kind: "recipient" } };
export const RecipientEdit: Story = { args: { kind: "recipientEdit" } };
export const RecipientNew: Story = { args: { kind: "recipientNew" } };
export const Webhooks: Story = { args: { kind: "webhooks" } };
export const Webhook: Story = { args: { kind: "webhook" } };
export const WebhookEdit: Story = { args: { kind: "webhookEdit" } };
export const WebhookNew: Story = { args: { kind: "webhookNew" } };
export const General: Story = { args: { kind: "general" } };
export const Smtp: Story = { args: { kind: "smtp" } };
