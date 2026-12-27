import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { PageHeader } from "@repo/ui";
import { AccountOverview } from "@/app/(app)/account/account-overview";
import { AccountTokensView } from "@/app/(app)/account/tokens/token-list";
import { TokenForm } from "@/app/(app)/account/tokens/token-form";
import { TokenDetail } from "@/app/(app)/account/tokens/token-detail";
import {
  TwoFactorEnroll,
  TwoFactorVerify,
} from "@/app/(app)/account/2fa/two-factor-forms";
import RootNotFound from "@/app/not-found";
import AppNotFound from "@/app/(app)/not-found";
import AdminNotFound from "@/app/admin/not-found";
import GlobalError from "@/app/global-error";
import { ApiUnavailableScreen } from "@/components/api-unavailable-screen";
import { RoleBadge } from "@/components/role-badge";
import { StoryPathContext } from "./adapters/next-navigation";
import { productFrame, productViewports } from "./frame";
import accountStyles from "@/app/(app)/account/account-pages.module.css";
import layout from "@/components/page-layout.module.css";
import type { TokenRowView } from "@/app/(app)/account/tokens/tokens";

// Fixture values exist only in Storybook; the product still reads its authenticated API.
const token: TokenRowView = {
  id: "preview-token",
  name: "운영팀 자동화",
  masked: "nwui_…demo",
  scopes: ["config:read"],
  status: "active",
  createdAt: "2026-10-01T00:00:00Z",
  lastUsedAt: "2026-10-02T00:00:00Z",
  expiresAt: "2030-01-01T00:00:00Z",
  revokedAt: null,
  revoked: false,
};
type Kind =
  | "account"
  | "tokens"
  | "token-new"
  | "token-new-off"
  | "token-detail"
  | "enroll"
  | "verify"
  | "root404"
  | "app404"
  | "admin404"
  | "global"
  | "api"
  | "roles";
// Frame address and last breadcrumb of the page each kind stands for; the rest is /account.
const paths: Partial<Record<Kind, { path: string; label: string }>> = {
  tokens: { path: "/account/tokens", label: "액세스 토큰" },
  "token-new": { path: "/account/tokens/new", label: "새로 만들기" },
  "token-new-off": { path: "/account/tokens/new", label: "새로 만들기" },
  "token-detail": { path: "/account/tokens/preview-token", label: token.name },
  enroll: { path: "/account/2fa", label: "2단계 인증" },
  verify: { path: "/account/2fa", label: "2단계 인증" },
  app404: { path: "/certificates/missing", label: "인증서" },
  admin404: { path: "/admin/users/missing", label: "사용자" },
};
function AccountPreview({ kind, hasPassword = true }: { kind: Kind; hasPassword?: boolean }) {
  if (kind === "account")
    return (
      <AccountOverview
        role="admin"
        account={{
          email: "operator@example.test",
          hasPassword: true,
          totpEnabled: true,
          logins: [
            {
              providerId: "company",
              name: "회사 로그인",
              linkedAt: "2026-10-01T05:00:00Z",
            },
          ],
        }}
      />
    );
  if (kind === "token-detail")
    return (
      <TokenDetail
        view={token}
        basePath="/account/tokens"
        revoke={{ id: "account.tokens.revoke", args: [] }}
      />
    );
  if (kind === "tokens") return <AccountTokensView rows={[token]} />;
  if (kind === "root404") return <RootNotFound />;
  if (kind === "app404") return <StoryPathContext.Provider value="/certificates/missing"><AppNotFound /></StoryPathContext.Provider>;
  if (kind === "admin404") return <StoryPathContext.Provider value="/admin/users/missing"><AdminNotFound /></StoryPathContext.Provider>;
  if (kind === "global") {
    // Render the actual fallback body without nesting a second html/body in Storybook's document.
    const document = GlobalError({
      error: Object.assign(new Error("preview"), { digest: "preview-id" }),
      retry: () => {},
    });
    return <>{document.props.children.props.children}</>;
  }
  if (kind === "api") return <ApiUnavailableScreen />;
  if (kind === "roles")
    return (
      <section className={layout.page}>
        <PageHeader title="역할" />
        <div className={accountStyles.accountMeta}>
          {(["admin", "editor", "viewer"] as const).map((role) => (
            <RoleBadge key={role} role={role} />
          ))}
        </div>
      </section>
    );
  const title =
    kind.startsWith("token-new")
      ? "새 액세스 토큰"
      : kind === "enroll"
        ? "2단계 인증"
        : "2단계 인증 확인";
  return (
    <section className={layout.page}>
      <PageHeader title={title} />
      {kind.startsWith("token-new") ? (
        <TokenForm
          hasPassword={hasPassword}
          kind="user"
          twoFactorEnabled={kind !== "token-new-off"}
          scopes={["config:read", "config:write", "nginx:reload", "user:manage"]}
          action={{ id: "account.tokens.issue", args: [] }}
          basePath="/account/tokens"
        />
      ) : kind === "enroll" ? (
        <TwoFactorEnroll
          hasPassword
          secret="PREVIEW-KEY-NOT-A-REAL-SECRET"
          qrDataUrl="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='220' height='220'%3E%3Crect width='220' height='220' fill='white'/%3E%3Ctext x='20' y='110'%3EQR preview%3C/text%3E%3C/svg%3E"
        />
      ) : (
        <TwoFactorVerify />
      )}
    </section>
  );
}
const meta = {
  id: "product-ui-impl-account-auth",
  title: "Product/계정과 인증 적용",
  component: AccountPreview,
  tags: ["!autodocs"],
  parameters: { layout: "fullscreen", viewport: { options: productViewports } },
  args: { kind: "account" },
  decorators: [
    (Story, context) =>
      ["root404", "global", "api"].includes(context.args.kind) ? (
        <Story />
      ) : (
        productFrame(() => ({
          ...(paths[context.args.kind] ?? { path: "/account", label: "계정" }),
          role: "admin",
        }))(Story, context)
      ),
  ],
} satisfies Meta<typeof AccountPreview>;
export default meta;
type Story = StoryObj<typeof meta>;
export const Account: Story = {};
export const Tokens: Story = { args: { kind: "tokens" } };
export const NewToken: Story = { args: { kind: "token-new" } };
export const NewTokenPasswordless: Story = { args: { kind: "token-new", hasPassword: false } };

function tokenFailure(hasPassword: boolean, message: string, fieldError = false): Story {
  return {
    args: { kind: "token-new", hasPassword },
    play: async ({ canvasElement }) => {
      const canvas = within(canvasElement);
      const name = canvas.getByLabelText("이름");
      const password = canvas.queryByLabelText("현재 비밀번호");
      const scope = canvas.getAllByRole("checkbox")[0]!;
      const expiry = canvas.getByLabelText("만료");
      const prior = window.__NWUI_PREVIEW_ACTION__;
      window.__NWUI_PREVIEW_ACTION__ = async (action, _, form) => {
        await expect(action?.id).toBe("account.tokens.issue");
        await expect(form.get("currentPassword")).toBe(hasPassword ? "fixture" : null);
        await expect(form.get("name")).toBe("내 토큰");
        await expect(form.get("expiry")).toBe("30d");
        await expect(form.getAll("scopes")).toEqual(["config:read"]);
        return fieldError
          ? { ok: false, error: "입력값이 올바르지 않습니다.", fieldErrors: { currentPassword: message } }
          : { ok: false, error: message };
      };
      try {
        await userEvent.type(name, "내 토큰");
        await userEvent.click(expiry);
        await userEvent.click(canvas.getByRole("option", { name: "30일" }));
        await waitFor(() => expect(expiry).toHaveTextContent("30일"));
        await userEvent.click(scope);
        if (password) await userEvent.type(password, "fixture");
        await userEvent.click(canvas.getByRole("button", { name: "토큰 발급" }));
        await expect(await canvas.findByRole("alert")).toHaveTextContent(message);
        if (password) await expect(password).toHaveValue("");
        await expect(name).toHaveValue("내 토큰");
        await expect(expiry).toHaveTextContent("30일");
        await expect(scope).toBeChecked();
      } finally {
        window.__NWUI_PREVIEW_ACTION__ = prior;
      }
    },
  };
}

export const NewTokenWrongPassword: Story = tokenFailure(true, "현재 비밀번호가 올바르지 않습니다.", true);
export const NewTokenBlocked: Story = tokenFailure(true, "실패가 잦아 잠시 차단되었습니다. 15분 뒤에 다시 시도하세요.");
export const NewTokenPasswordlessExpired: Story = tokenFailure(false, "본인 확인을 위해 로그아웃 후 다시 로그인하고 10분 안에 진행하세요.");
export const NewTokenNeedsTwoFactor: Story = { args: { kind: "token-new-off" } };
export const Token: Story = { args: { kind: "token-detail" } };
export const Enroll: Story = { args: { kind: "enroll" } };
export const VerifySession: Story = { args: { kind: "verify" } };
export const Root404: Story = { args: { kind: "root404" } };
export const App404: Story = { args: { kind: "app404" } };
export const Admin404: Story = { args: { kind: "admin404" } };
export const GlobalFailure: Story = { args: { kind: "global" } };
export const ApiUnavailable: Story = { args: { kind: "api" } };
export const Roles: Story = { args: { kind: "roles" } };
