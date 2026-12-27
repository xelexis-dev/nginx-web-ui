// WP-3H: production admin/account-token components, safe DTO fixtures, no network or stored secrets.
import { expect, fn, userEvent, waitFor, within } from "storybook/test";
import {
  AdminTwoFactor,
  AdminUserResultNotice,
} from "@/app/admin/users/admin-two-factor";
import { adminPasskeyRemovedMessage } from "@/components/passkeys/admin-passkey-removed-message";
import { AdminPasskeys } from "@/components/passkeys/admin-passkeys";
import { passkeyListView } from "@/lib/passkey-api";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { FormStack, PageHeader, Select } from "@repo/ui";
import { ApiForm, ApiFormButton, ApiFormGroup, ApiFormIconButton } from "@/components/api-form";
import { UserForm } from "@/app/admin/users/user-form";
import { EditUserForms } from "@/app/admin/users/[id]/edit/edit-user-forms";
import { UserList } from "@/app/admin/users/user-list";
import { UserDetailView } from "@/app/admin/users/user-detail";
import { UserDetailActions } from "@/app/admin/users/[id]/detail-actions";
import { PendingListView } from "@/app/admin/pending/pending-list";
import pendingStyles from "@/app/admin/pending/pending.module.css";
import oauthStyles from "@/app/admin/oauth/oauth.module.css";
import { ProviderForm } from "@/app/admin/oauth/provider-form";
import { ProviderListView } from "@/app/admin/oauth/provider-list";
import { ProviderToggle, ProviderToggles, ToggleRefusal } from "@/app/admin/oauth/provider-toggle";
import {
  ProviderDetailView,
  ProviderDetailActions,
} from "@/app/admin/oauth/provider-detail";
import { BaseUrlForm } from "@/app/admin/settings/general/base-url-form";
import { MetricsForm } from "@/app/admin/settings/general/metrics-form";
import { RetentionForm } from "@/app/admin/settings/general/retention-form";
import { SmtpForm } from "@/app/admin/settings/smtp/smtp-form";
import { SecurityForm } from "@/app/admin/security/security-form";
import { ConnectedGateways } from "@/app/admin/security/connected-gateways";
import { type SecretRow, SecretsHealthView } from "@/app/admin/secrets/secrets-health";
import { MailRecipientForm } from "@/app/admin/notifications/mail/recipient-form";
import { RecipientListView } from "@/app/admin/notifications/mail/recipient-list";
import { RecipientDetailView } from "@/app/admin/notifications/mail/recipient-detail";
import { MailRecipientDetailActions } from "@/app/admin/notifications/mail/[id]/detail-actions";
import { WebhookForm } from "@/app/admin/notifications/webhooks/webhook-form";
import { WebhookListView } from "@/app/admin/notifications/webhooks/webhook-list";
import { WebhookDetailView } from "@/app/admin/notifications/webhooks/webhook-detail";
import { WebhookDetailActions } from "@/app/admin/notifications/webhooks/[id]/detail-actions";
import { TokenForm } from "@/app/(app)/account/tokens/token-form";
import {
  AccountTokensView,
  ServerTokensView,
} from "@/app/(app)/account/tokens/token-list";
import type { RevokeTokenState } from "@/app/(app)/account/tokens/form-types";
import { TokenDetail } from "@/app/(app)/account/tokens/token-detail";
import type { TokenScope } from "@repo/contracts";
import layout from "@/components/page-layout.module.css";
import { RETENTION } from "./fixtures";
import { ProductFrame, productViewports } from "./frame";
import { userName, userTarget } from "@/lib/user-name";
import { announceResult, clearResult, type ResultNotice } from "@/lib/result-notice";
import { StoryPathContext } from "./adapters/next-navigation";
import { webFont } from "../web-font";

const CANARY = "WP3H_STORED_SECRET_MUST_NOT_RENDER";
const user = {
  id: "user-1",
  email: "operator@example.test",
  displayName: "운영자",
  role: "editor" as const,
  enabled: true,
  approved: true,
  hasPassword: true,
  totpEnabled: false,
  methods: "비밀번호 · OIDC",
  providers: ["OIDC"],
  lastSeenAt: "2026-11-30T07:14:00Z",
  createdAt: "2026-10-01T05:00:00Z",
  passwordHash: CANARY,
};
const provider = {
  id: "oidc-1",
  name: "회사 로그인",
  issuer: "https://identity.example.test",
  clientId: "nwui-preview",
  scope: "openid email profile",
  enabled: true,
  sortOrder: 0,
  linkedUsers: 2,
  callbackUrl: "https://nginx.example.test/api/auth/callback/oidc-1",
  clientSecret: CANARY,
};
const recipient = {
  id: "mail-1",
  label: "운영팀",
  address: "operators@example.test",
  enabled: true,
  events: ["cert.failed"],
  lastAttemptAt: null,
  lastSuccessAt: null,
  lastError: null,
};
const webhook = {
  id: "hook-1",
  name: "운영 알림",
  enabled: true,
  format: "generic" as const,
  events: ["cert.failed"],
  lastAttemptAt: null,
  lastSuccessAt: null,
  lastStatus: null,
  lastError: null,
  bodyTemplate: "",
  maskedUrl: "https://hooks.example.test/…",
  headerNames: ["Authorization"],
  openError: null,
  url: CANARY,
  headers: CANARY,
};
const webhookEditRevision = "hook-1:1764486840000000";
const smtp = {
  enabled: true,
  host: "smtp.example.test",
  port: 587,
  secure: false,
  username: "notifications@example.test",
  fromEmail: "notifications@example.test",
  fromName: "nginx-web-ui",
  rejectUnauthorized: true,
  password: CANARY,
};
const token = {
  id: "token-1",
  name: "운영 도구",
  masked: "nwui_••••abcd",
  scopes: ["config:read"],
  status: "active" as const,
  createdAt: "2026-10-01T05:00:00Z",
  lastUsedAt: null,
  expiresAt: "2027-01-01T05:00:00Z",
  revokedAt: null,
  revoked: false,
  token: CANARY,
};
const serverScopes: TokenScope[] = [
  "node:pair",
  "config:read",
  "config:write",
  "nginx:reload",
];
const userScopes: TokenScope[] = [
  "config:read",
  "config:write",
  "nginx:reload",
];
const scenes = {
  "user-passkeys-removed": ["/admin/users/user-1", "사용자"],
  "user-results": ["/admin/users/user-1", "사용자"],
  "user-2fa-on": ["/admin/users/user-1", "사용자"],
  "user-2fa-confirm": ["/admin/users/user-1", "사용자"],
  "user-2fa-wrong": ["/admin/users/user-1", "사용자"],
  "user-2fa-conflict": ["/admin/users/user-1", "사용자"],
  "user-2fa-rate": ["/admin/users/user-1", "사용자"],
  "user-2fa-success": ["/admin/users/user-1", "사용자"],
  "user-2fa-off": ["/admin/users/user-1", "사용자"],
  "user-2fa-self": ["/admin/users/user-1", "사용자"],
  "user-2fa-oidc": ["/admin/users/user-1", "사용자"],
  "user-2fa-oidc-nothing": ["/admin/users/user-1", "사용자"],
  "user-2fa-zero": ["/admin/users/user-1", "사용자"],
  "user-new": ["/admin/users/new", "새 사용자"],
  "user-edit": ["/admin/users/user-1/edit", "사용자 수정"],
  "user-oauth-edit": ["/admin/users/user-1/edit", "사용자 수정"],
  users: ["/admin/users", "사용자"],
  "user-detail": ["/admin/users/user-1", "사용자"],
  "user-self": ["/admin/users/user-1", "사용자"],
  pending: ["/admin/pending", "승인 대기"],
  "oauth-new": ["/admin/oauth/new", "새 공급자"],
  "oauth-edit": ["/admin/oauth/oidc-1/edit", "공급자 수정"],
  "oauth-list": ["/admin/oauth", "OAuth 로그인"],
  "oauth-detail": ["/admin/oauth/oidc-1", "회사 로그인"],
  general: ["/admin/settings/general", "일반"],
  smtp: ["/admin/settings/smtp", "SMTP 설정"],
  security: ["/admin/security", "보안"],
  secrets: ["/admin/secrets", "저장된 비밀값"],
  "mail-new": ["/admin/notifications/mail/new", "새 메일 수신처"],
  "mail-edit": ["/admin/notifications/mail/mail-1/edit", "메일 수신처 수정"],
  "mail-list": ["/admin/notifications/mail", "메일"],
  "mail-detail": ["/admin/notifications/mail/mail-1", "운영팀"],
  "webhook-new": ["/admin/notifications/webhooks/new", "새 Webhook"],
  "webhook-edit": ["/admin/notifications/webhooks/hook-1/edit", "Webhook 수정"],
  "webhook-list": ["/admin/notifications/webhooks", "Webhook"],
  "webhook-detail": ["/admin/notifications/webhooks/hook-1", "운영 알림"],
  "server-token-new": ["/admin/tokens/new", "새 서버 토큰"],
  "server-token-list": ["/admin/tokens", "서버 토큰"],
  "server-token-detail": ["/admin/tokens/token-1", "운영 도구"],
  "user-token-new": ["/account/tokens/new", "새 액세스 토큰"],
  "viewer-token-new": ["/account/tokens/new", "새 액세스 토큰"],
  "user-token-list": ["/account/tokens", "액세스 토큰"],
  "user-token-detail": ["/account/tokens/token-1", "운영 도구"],
} as const;
type Kind = keyof typeof scenes;
function AdminPage({ kind }: { kind: Kind }) {
  const header = (children: React.ReactNode) => (
    <section className={layout.page}>
      <PageHeader title={scenes[kind][1]} description={kind === "user-edit" || kind === "user-oauth-edit" ? userTarget(user) : undefined} />
      {children}
    </section>
  );
  if (kind === "user-new") return header(<UserForm />);
  if (kind === "user-edit" || kind === "user-oauth-edit")
    return header(
      <EditUserForms
        id={user.id}
        currentRole={user.role}
        hasPassword={kind !== "user-oauth-edit"}
      />,
    );
  if (kind === "users")
    return (
      <UserList
        items={[
          user,
          {
            ...user,
            id: "viewer-1",
            lastSeenAt: "2026-10-05T08:30:00Z",
            email: "viewer@example.test",
            role: "viewer",
          },
          {
            ...user,
            id: "pending-1",
            displayName: null,
            email: "pending@example.test",
            role: "viewer",
            approved: false,
            lastSeenAt: null,
          },
        ]}
        selfUserId="actor"
      />
    );
  if (
    kind === "user-detail" ||
    kind === "user-self" ||
    kind.startsWith("user-2fa-") ||
    kind === "user-passkeys-removed" ||
    kind === "user-results"
  ) {
    const isSelf = kind === "user-self" || kind === "user-2fa-self";
    const canRemove = !kind.startsWith("user-2fa-oidc");
    const target = {
      ...user,
      totpEnabled: !["user-2fa-off", "user-2fa-success", "user-2fa-oidc-nothing"].includes(kind),
    };
    const keys = passkeyListView({
      availability: { available: true, reason: null },
      currentOrigin: "https://admin.example.test",
      hasPassword: true,
      canRemove,
      passkeys: ["user-2fa-zero", "user-2fa-success", "user-2fa-oidc-nothing"].includes(kind)
        ? []
        : [
            {
              id: "key-1",
              name: "개인 노트북",
              origin: "https://admin.example.test",
              rpId: "admin.example.test",
              createdAt: user.createdAt,
              lastUsedAt: null,
              backupEligible: true,
              backupState: false,
              unavailableHere: false,
            },
          ],
    });
    return (
      <UserDetailView
        user={target}
        isSelf={isSelf}
        result={
          kind === "user-2fa-success" ||
          kind === "user-passkeys-removed" ||
          kind === "user-results" ? (
            <AdminUserResultNotice
              message={[
                kind !== "user-passkeys-removed"
                  ? "2단계 인증을 초기화했습니다. 인증 앱 등록, 백업 코드와 패스키를 삭제하고 사용자의 로그인을 종료했습니다."
                  : null,
                kind !== "user-2fa-success"
                  ? adminPasskeyRemovedMessage(isSelf)
                  : null,
              ]
                .filter(Boolean)
                .join(" ")}
            />
          ) : null
        }
        detailActions={
          <UserDetailActions targetName={userTarget(user)} id={user.id} isSelf={isSelf} enabled />
        }
        twoFactor={
          <AdminTwoFactor
            user={target}
            isSelf={isSelf}
            canReset={canRemove}
            passkeyCount={keys.passkeys.length}
          />
        }
        passkeys={
          <AdminPasskeys
            data={keys}
            isSelf={isSelf}
            userId={user.id}
            email={userTarget(target)}
          />
        }
      />
    );
  }
  if (kind === "pending")
    return (
      <ApiFormGroup>
        <PendingListView
          pending={[
            {
              id: user.id,
              email: user.email,
              displayName: user.displayName,
              provider: "OIDC",
              createdAt: user.createdAt,
            },
            {
              id: "pending-second",
              email: "sea@example.com",
              displayName: "이바다",
              provider: "OIDC",
              createdAt: user.createdAt,
            },
          ]}
          approvalForm={(u) => (
            <ApiForm focusErrors
              id={`approve-${u.id}`}
              action={{ id: "admin.pending.approve", args: [] }}
              className={`${oauthStyles.actions} ${pendingStyles.approval}`}
            >
              <input type="hidden" name="id" value={u.id} />
              <Select
                size="sm"
                name="role"
                defaultValue="viewer"
                options={["viewer", "editor", "admin"].map((value) => ({
                  value,
                  label: value,
                }))}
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
  if (kind === "oauth-new" || kind === "oauth-edit")
    return header(
      <ProviderForm
        mode={kind === "oauth-new" ? "create" : "edit"}
        defaults={kind === "oauth-edit" ? provider : undefined}
        callbackUrl={kind === "oauth-edit" ? provider.callbackUrl : undefined}
        appUrl="https://nginx.example.test"
      />,
    );
  if (kind === "oauth-list")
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
  if (kind === "oauth-detail")
    return (
      <ProviderDetailView
        provider={provider}
        deleteForm={<ProviderDetailActions id={provider.id} targetName={provider.name} linkedUsers={provider.linkedUsers} />}
      />
    );
  if (kind === "general")
    return header(
      <FormStack>
        <BaseUrlForm defaultValue="https://nginx.example.test" />
        <MetricsForm
          defaultRetentionDays="30"
          defaultExcludedHosts="admin.example.test"
        />
        <RetentionForm values={RETENTION} />
      </FormStack>,
    );
  if (kind === "smtp")
    return header(<SmtpForm defaults={smtp} hasStoredPassword />);
  if (kind === "security")
    return header(
      <>
        <SecurityForm requireAdmin requireUser={false} requireOauth={false} />
        <ConnectedGateways
          rows={[
            {
              id: "gateway-1",
              name: "운영 게이트웨이",
              role: "editor",
              createdAt: user.createdAt,
              lastUsedAt: null,
              lastUsedIp: null,
              revokedAt: null,
            },
          ]}
        />
      </>,
    );
  if (kind === "secrets") {
    const broken: SecretRow = {
      group: "인증서",
      label: "api.example.test, files.example.test",
      state: "sealed-broken",
      recovery: "인증서를 다시 발급하거나, 보관하던 개인키로 다시 가져오세요.",
      href: "/certificates/api",
    };
    return (
      <SecretsHealthView
        rows={[
          broken,
          {
            group: "메일(SMTP)",
            label: smtp.host,
            state: "sealed-ok",
            recovery: "SMTP 설정에서 비밀번호를 다시 입력하세요.",
            href: "/admin/settings/smtp",
          },
        ]}
        broken={[broken]}
        plaintext={[]}
      />
    );
  }
  if (kind === "mail-new" || kind === "mail-edit")
    return header(
      <MailRecipientForm
        mode={kind === "mail-new" ? "create" : "edit"}
        smtpReady
        defaults={{
          ...recipient,
          id: kind === "mail-edit" ? recipient.id : undefined,
          label: recipient.label ?? "",
        }}
      />,
    );
  if (kind === "mail-list")
    return <RecipientListView recipients={[recipient]} mailer={{ ok: true }} />;
  if (kind === "mail-detail")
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
  if (kind === "webhook-new" || kind === "webhook-edit")
    return header(
      <WebhookForm
        mode={kind === "webhook-new" ? "create" : "edit"}
        defaults={{
          ...webhook,
          id: kind === "webhook-edit" ? webhook.id : undefined,
          editRevision: kind === "webhook-edit" ? webhookEditRevision : undefined,
        }}
        maskedUrl={kind === "webhook-edit" ? webhook.maskedUrl : undefined}
        storedHeaderNames={kind === "webhook-edit" ? webhook.headerNames : []}
      />,
    );
  if (kind === "webhook-list") return <WebhookListView targets={[webhook]} />;
  if (kind === "webhook-detail")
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
  const server = kind.startsWith("server-");
  const basePath = server ? "/admin/tokens" : "/account/tokens";
  if (kind.endsWith("token-new"))
    return header(
      <TokenForm
        hasPassword
        kind={server ? "server" : "user"}
        scopes={
          server
            ? serverScopes
            : kind === "viewer-token-new"
              ? ["config:read"]
              : userScopes
        }
        basePath={basePath}
        action={{
          id: server ? "admin.tokens.issue" : "account.tokens.issue",
          args: [],
        }}
      />,
    );
  if (kind.endsWith("token-list"))
    return server ? (
      <ServerTokensView rows={[token]} />
    ) : (
      <AccountTokensView rows={[token]} />
    );
  return (
    <TokenDetail
      view={token}
      basePath={basePath}
      revoke={{
        id: server ? "admin.tokens.revoke" : "account.tokens.revoke",
        args: [],
      }}
    />
  );
}
const meta = {
  id: "product-admin-pages",
  title: "Product/Admin package",
  component: AdminPage,
  tags: ["!autodocs"],
  parameters: { layout: "fullscreen", viewport: { options: productViewports } },
  args: { kind: "user-new" },
  decorators: [
    (Story, context) => (
      <ProductFrame
        path={scenes[context.args.kind!][0]}
        label={scenes[context.args.kind!][1]}
        role={context.args.kind === "viewer-token-new" ? "viewer" : "admin"}
        storyId={context.id}
        viewport={undefined}
      >
        <Story />
      </ProductFrame>
    ),
  ],
} satisfies Meta<typeof AdminPage>;
export default meta;
type Story = StoryObj<typeof meta>;
export const UserNew: Story = { args: { kind: "user-new" } };
/** The line under the role is there only while viewer is chosen, and belongs to the field. */
export const UserNewRoleNote: Story = {
  args: { kind: "user-new" },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const note = "viewer도 로그에서 모든 사이트의 요청 주소를 볼 수 있습니다.";
    const role = canvas.getByRole("combobox", { name: "역할" });
    await expect(canvas.getByText(note)).toBeVisible();
    await expect(role).toHaveAccessibleDescription(note);
    for (const other of ["editor", "admin"]) {
      await userEvent.click(role);
      await userEvent.click(canvas.getByRole("option", { name: other }));
      await expect(canvas.queryByText(note)).not.toBeInTheDocument();
      await expect(role).not.toHaveAccessibleDescription();
    }
    await userEvent.click(role);
    await userEvent.click(canvas.getByRole("option", { name: "viewer" }));
    await expect(role).toHaveAccessibleDescription(note);
  },
};
export const UserEdit: Story = { args: { kind: "user-edit" } };
export const UserOauthEdit: Story = { args: { kind: "user-oauth-edit" } };
export const Users: Story = { args: { kind: "users" } };
export const UserDetail: Story = { args: { kind: "user-detail" } };
export const UserSelf: Story = { args: { kind: "user-self" } };
/** 답이 올 때까지 누른 「승인」만 돌고, 너비는 그대로다. 같은 줄의 「거절」은 아이콘 그대로 잠긴다. */
export const PendingApprove: Story = {
  args: { kind: "pending" },
  // 「승인」 is a command and goes through the stand-in, not through fetch. It is answered when the story is left: an
  // action that never ends would hold back the next story.
  beforeEach: () => {
    const previous = window.__NWUI_PREVIEW_ACTION__;
    let end: (state: unknown) => void = () => {};
    window.__NWUI_PREVIEW_ACTION__ = () => new Promise<unknown>((resolve) => { end = resolve; });
    return () => {
      window.__NWUI_PREVIEW_ACTION__ = previous;
      end({ ok: false });
    };
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const row = within(canvas.getByRole("row", { name: /이바다/ }));
    const button = row.getByRole("button", { name: "이바다 승인" });
    await webFont(canvasElement);
    const width = button.getBoundingClientRect().width;
    await expect(width).toBeCloseTo(28);
    await userEvent.click(button);
    await waitFor(() => expect(button).toHaveAccessibleName("이바다 승인 중"));
    await expect(button).toBeDisabled();
    await expect(button.getBoundingClientRect().width).toBeCloseTo(width);
    const reject = row.getByRole("button", { name: "이바다 거절" });
    await expect(reject).toBeDisabled();
    await expect(reject).not.toHaveAttribute("aria-busy", "true");
    await expect(canvas.getByRole("button", { name: "운영자 승인" })).toBeEnabled();
  },
};
export const Pending: Story = {
  args: { kind: "pending" },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const row = canvas.getByRole("row", { name: /이바다/ });
    const trigger = within(row).getByRole("combobox", { name: "승인할 역할" });
    await userEvent.click(trigger);
    const list = await canvas.findByRole("listbox", { name: "승인할 역할" });
    const box = list.parentElement!;
    await expect(getComputedStyle(box).position).toBe("fixed");
    await expect(box.getBoundingClientRect().left).toBeCloseTo(trigger.getBoundingClientRect().left);
    await expect(box.getBoundingClientRect().width).toBeCloseTo(trigger.getBoundingClientRect().width);
  },
};
// No command stands behind a story, so it announces the result itself.
const pendingResult = (notice: ResultNotice, sentence: string): Story => ({
  args: { kind: "pending" },
  decorators: [
    (Story) => <StoryPathContext.Provider value="/admin/pending"><Story /></StoryPathContext.Provider>,
  ],
  beforeEach: () => {
    announceResult("/admin/pending", notice);
    return clearResult;
  },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).findByText(sentence)).resolves.toBeVisible();
  },
});
export const PendingApproved: Story = pendingResult(
  { kind: "user-approved", name: "이현우", role: "editor" },
  "이현우 사용자를 editor 역할로 승인했습니다.",
);
/** The external login sent neither a name nor a confirmed address. */
export const PendingApprovedNameless: Story = pendingResult(
  { kind: "user-approved", name: "(이름 없음)", role: "editor" },
  "(이름 없음) 사용자를 editor 역할로 승인했습니다.",
);
export const PendingRejected: Story = pendingResult(
  { kind: "user-rejected", name: "박서연" },
  "박서연 사용자를 거절했습니다. 「사용자」 목록에 「비활성」으로 남습니다.",
);
export const PendingAlreadyHandled: Story = pendingResult(
  { kind: "user-already-handled" },
  "다른 관리자가 이미 처리한 사용자입니다. 「사용자」 목록에서 상태를 확인하세요.",
);
export const OauthNew: Story = { args: { kind: "oauth-new" } };
export const OauthEdit: Story = { args: { kind: "oauth-edit" } };
export const OauthList: Story = { args: { kind: "oauth-list" } };
export const OauthStopQuestion: Story = {
  name: "OAuth 로그인 · 사용 중지 확인",
  args: { kind: "oauth-list" },
  globals: { viewport: { value: "p1440" } },
  render: () => (
    <ProviderToggles>
      <ProviderListView
        providers={[provider]}
        refusal={<ToggleRefusal />}
        toggleForm={(p) => <ProviderToggle id={p.id} name={p.name} enabled={p.enabled} linkedUsers={p.linkedUsers} />}
      />
    </ProviderToggles>
  ),
  play: async ({ canvasElement }) => {
    const doc = canvasElement.ownerDocument;
    const canvas = within(canvasElement);
    const body = within(doc.body);
    const action = fn<NonNullable<Window["__NWUI_PREVIEW_ACTION__"]>>()
      .mockResolvedValue({ ok: true });
    const previous = window.__NWUI_PREVIEW_ACTION__;
    window.__NWUI_PREVIEW_ACTION__ = action;
    try {
      await expect(window.innerWidth).toBeGreaterThan(768);
      await userEvent.click(canvas.getByRole("button", { name: "사용 중지" }));
      const dialog = await body.findByRole("dialog", { name: "사용 중지" });
      const panel = within(dialog);
      const title = panel.getByRole("heading", { name: "사용 중지" });
      const description = panel.getByText(
        "연결된 사용자는 바로 로그아웃됩니다. 이 공급자로만 로그인하던 사람은 다시 켤 때까지 로그인할 수 없습니다. 내 계정도 해당하면 로그인 화면으로 이동합니다.",
      );
      const cancel = panel.getByRole("button", { name: "취소" });
      const confirm = panel.getByRole("button", { name: "사용 중지" });
      await doc.fonts.ready;

      const contentRight = dialog.getBoundingClientRect().left + dialog.clientLeft + dialog.clientWidth;
      const range = doc.createRange();
      for (const element of [title, description, panel.getByText("대상"), panel.getByText(provider.name), cancel, confirm]) {
        await expect(element.scrollWidth).toBeLessThanOrEqual(element.clientWidth);
        await expect(element.getBoundingClientRect().right).toBeLessThanOrEqual(contentRight);
        range.selectNodeContents(element);
        await expect(range.getBoundingClientRect().right).toBeLessThanOrEqual(contentRight);
      }
      range.selectNodeContents(description);
      await expect(new Set(Array.from(range.getClientRects(), (rect) => rect.top)).size).toBeGreaterThan(1);

      // The standalone ConfirmDialog uses the standard button height from the root.
      const buttonHeight = parseFloat(getComputedStyle(doc.documentElement).getPropertyValue("--size-ctl"));
      await expect(cancel.getBoundingClientRect().height).toBe(buttonHeight);
      await expect(confirm.getBoundingClientRect().height).toBe(buttonHeight);

      await userEvent.click(cancel);
      await waitFor(() => expect(dialog).not.toBeVisible());
      await expect(action).not.toHaveBeenCalled();
    } finally {
      window.__NWUI_PREVIEW_ACTION__ = previous;
    }
  },
};
export const OauthDetail: Story = { args: { kind: "oauth-detail" } };
export const General: Story = { args: { kind: "general" } };
export const Smtp: Story = { args: { kind: "smtp" } };
export const Security: Story = { args: { kind: "security" } };
export const DisconnectGateway: Story = {
  args: { kind: "security" },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const body = within(canvasElement.ownerDocument.body);
    const trigger = canvas.getByRole("button", { name: "연결 끊기" });
    const action = fn<NonNullable<Window["__NWUI_PREVIEW_ACTION__"]>>()
      .mockResolvedValue({ ok: true });
    const previous = window.__NWUI_PREVIEW_ACTION__;
    window.__NWUI_PREVIEW_ACTION__ = action;
    try {
      await userEvent.click(trigger);
      const dialog = await body.findByRole("dialog", { name: "연결 끊기" });
      const panel = within(dialog);
      await expect(panel.getByText("운영 게이트웨이")).toBeVisible();
      await expect(action).not.toHaveBeenCalled();

      await userEvent.click(panel.getByRole("button", { name: "취소" }));
      await waitFor(() => expect(dialog).not.toBeVisible());
      await expect(trigger).toHaveFocus();
      await expect(action).not.toHaveBeenCalled();

      await userEvent.click(trigger);
      await userEvent.click(panel.getByRole("button", { name: "연결 끊기" }));
      await waitFor(() => expect(dialog).not.toBeVisible());
      await expect(action).toHaveBeenCalledTimes(1);
      const [ref, , form] = action.mock.calls[0]!;
      await expect(ref).toEqual({ id: "admin.security.revokeGateway", args: [] });
      await expect(Array.from(form.entries())).toEqual([["id", "gateway-1"]]);
    } finally {
      window.__NWUI_PREVIEW_ACTION__ = previous;
    }
  },
};

export const Secrets: Story = { args: { kind: "secrets" } };
export const MailNew: Story = { args: { kind: "mail-new" } };
export const MailEdit: Story = { args: { kind: "mail-edit" } };
export const MailList: Story = { args: { kind: "mail-list" } };
export const MailDetail: Story = { args: { kind: "mail-detail" } };
export const WebhookNew: Story = { args: { kind: "webhook-new" } };
export const WebhookEdit: Story = { args: { kind: "webhook-edit" } };
export const WebhookList: Story = { args: { kind: "webhook-list" } };
export const WebhookDetail: Story = { args: { kind: "webhook-detail" } };
export const ServerTokenNew: Story = { args: { kind: "server-token-new" } };
export const ServerTokenList: Story = { args: { kind: "server-token-list" } };
export const ServerTokenDetail: Story = {
  args: { kind: "server-token-detail" },
};
export const UserTokenNew: Story = { args: { kind: "user-token-new" } };
export const ViewerTokenNew: Story = { args: { kind: "viewer-token-new" } };
export const UserTokenList: Story = { args: { kind: "user-token-list" } };
export const UserTokenDetail: Story = { args: { kind: "user-token-detail" } };

export const ServerTokensEmpty: Story = {
  args: { kind: "server-token-list" },
  render: () => <ServerTokensView rows={[]} />,
};
export const UserTokensEmpty: Story = {
  args: { kind: "user-token-list" },
  render: () => <AccountTokensView rows={[]} />,
};
export const ServerTokenRevokedNotice: Story = {
  args: { kind: "server-token-list" },
  render: () => <ServerTokensView rows={[token]} revokedName="이전 연결" />,
};
export const UserTokenRevokedNotice: Story = {
  args: { kind: "user-token-list" },
  render: () => <AccountTokensView rows={[token]} revokedName="이전 연결" />,
};

function tokenRevokeStory(server: boolean): Story {
  let complete: ((state: RevokeTokenState) => void) | undefined;
  const revoke = fn((_state: RevokeTokenState, _form: FormData) =>
    new Promise<RevokeTokenState>((resolve) => { complete = resolve; }),
  );
  return {
    args: { kind: server ? "server-token-detail" : "user-token-detail" },
    render: () => <TokenDetail view={token} basePath={server ? "/admin/tokens" : "/account/tokens"} revoke={revoke} />,
    play: async ({ canvasElement }) => {
      revoke.mockClear();
      const canvas = within(canvasElement);
      const trigger = canvas.getByRole("button", { name: "토큰 해지" });
      await userEvent.click(trigger);
      const dialog = await canvas.findByRole("dialog", { name: "토큰 해지" });
      const panel = within(dialog);
      await expect(panel.getByText(`${token.name} · ${token.masked}`)).toBeVisible();
      await userEvent.click(panel.getByRole("button", { name: "취소" }));
      await waitFor(() => expect(dialog).not.toBeVisible());
      await expect(revoke).not.toHaveBeenCalled();

      await userEvent.click(trigger);
      await userEvent.click(panel.getByRole("button", { name: "토큰 해지" }));
      try {
        await expect(await panel.findByRole("button", { name: "해지 중…" })).toBeDisabled();
        await expect(panel.getByRole("button", { name: "취소" })).toBeDisabled();
        await expect(panel.getByRole("button", { name: "닫기" })).toBeDisabled();
        await expect(revoke).toHaveBeenCalledTimes(1);
        const [, form] = revoke.mock.calls[0]!;
        await expect(Array.from(form.entries())).toEqual([["id", token.id]]);
      } finally {
        complete?.({ ok: false, error: "다시 시도하세요." });
      }

      await expect(await canvas.findByText("해지하지 못했습니다")).toBeVisible();
      await expect(canvas.getByText("다시 시도하세요.")).toBeVisible();
      await waitFor(() => expect(dialog).not.toBeVisible());
    },
  };
}

export const ServerTokenRevoke: Story = tokenRevokeStory(true);
export const UserTokenRevoke: Story = tokenRevokeStory(false);


export const UserTwoFactorOn: Story = { args: { kind: "user-2fa-on" } };
export const UserTwoFactorOff: Story = { args: { kind: "user-2fa-off" } };
export const UserTwoFactorSelf: Story = { args: { kind: "user-2fa-self" } };
export const UserTwoFactorOidc: Story = { args: { kind: "user-2fa-oidc" } };
/** Nothing to reset and nothing to remove: no notice for an administrator without a password. */
export const UserTwoFactorOidcNothing: Story = { args: { kind: "user-2fa-oidc-nothing" } };
export const UserTwoFactorSuccess: Story = {
  args: { kind: "user-2fa-success" },
};
const openReset: NonNullable<Story["play"]> = async ({ canvasElement }) => {
  const canvas = within(canvasElement);
  await userEvent.click(canvas.getByRole("button", { name: "2단계 인증 초기화" }));
  await expect(canvas.getByRole("dialog")).toBeVisible();
  await expect(canvas.getByLabelText("내 관리자 비밀번호")).toBeVisible();
  await expect(canvas.getByLabelText("내 관리자 비밀번호")).toHaveFocus();
};
export const UserTwoFactorConfirm: Story = {
  args: { kind: "user-2fa-confirm" },
  play: openReset,
};
export const UserTwoFactorZero: Story = {
  args: { kind: "user-2fa-zero" },
  play: openReset,
};
const errorReset = (
  kind: "user-2fa-wrong" | "user-2fa-conflict" | "user-2fa-rate",
): Story => ({
  args: { kind },
  play: async (context) => {
    await openReset(context);
    const dialog = within(context.canvasElement).getByRole("dialog");
    const message =
      kind === "user-2fa-wrong"
        ? "내 관리자 비밀번호가 올바르지 않습니다."
        : kind === "user-2fa-conflict"
          ? "2단계 인증이 설정되어 있지 않습니다."
          : "실패가 잦아 잠시 차단되었습니다. 15분 뒤에 다시 시도하세요.";
    window.__NWUI_PREVIEW_ACTION__ = async () =>
      kind === "user-2fa-wrong"
        ? { ok: false, fieldErrors: { currentPassword: message } }
        : { ok: false, error: message };
    try {
      await userEvent.type(
        within(dialog).getByLabelText("내 관리자 비밀번호"),
        "preview-password",
      );
      await userEvent.click(
        within(dialog).getByRole("button", { name: "2단계 인증 초기화" }),
      );
      await expect(within(dialog).getByText(message)).toBeVisible();
    } finally {
      delete window.__NWUI_PREVIEW_ACTION__;
    }
  },
});
export const UserTwoFactorWrongPassword: Story = errorReset("user-2fa-wrong");
export const UserTwoFactorConflict: Story = errorReset("user-2fa-conflict");
export const UserTwoFactorRateLimited: Story = errorReset("user-2fa-rate");

export const UserPasskeysRemoved: Story = {
  args: { kind: "user-passkeys-removed" },
};
export const UserRedirectResults: Story = { args: { kind: "user-results" } };
