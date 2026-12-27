import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { Banner, PageHeader } from "@repo/ui";
import { ProductFrame, productViewports } from "./frame";
import layout from "@/components/page-layout.module.css";
import { AccountOverview } from "@/app/(app)/account/account-overview";
import { ChangePasswordForm } from "@/app/(app)/account/change-password-form";
import { LinkedLogins } from "@/app/(app)/account/linked-logins";
import { LinkLoginForm } from "@/app/(app)/account/linked-logins/new/link-login-form";
import {
  TwoFactorEnroll,
  TwoFactorVerify,
  TwoFactorDisable,
} from "@/app/(app)/account/2fa/two-factor-forms";
import { TwoFactorManagement } from "@/app/(app)/account/2fa/two-factor-management";
import { RegenerateBackupCodesForm } from "@/app/(app)/account/2fa/regenerate-backup-codes-form";
import { BackupCodesCard } from "@/app/(app)/account/2fa/backup-codes-card";
import { RenamePasskeyForm } from "@/components/passkeys/passkey-forms";
import { RemovePasskeyDialog } from "@/components/passkeys/remove-passkey-dialog";
import { PasskeyDetailView } from "@/app/(app)/account/passkeys/passkey-detail";
import { NewPasskeyView } from "@/app/(app)/account/passkeys/new-passkey";
import { AdminPasskeys } from "@/components/passkeys/admin-passkeys";
import { AccountPasskeys } from "@/components/passkeys/passkey-list";
import type { PasskeyListView } from "@/lib/passkey-api";
const row = {
  id: "fixture-key",
  rpId: "account.example.test",
  origin: "https://account.example.test",
  name: "개인 노트북",
  address: "account.example.test",
  createdAt: "2026-11-01T09:00:00Z",
  lastUsedAt: null,
  backupEligible: true,
  backupState: true,
  unavailableHere: false,
};
const data: PasskeyListView = {
  passkeys: [row],
  availability: { available: true, reason: null },
  currentAddress: "account.example.test",
  hasPassword: true,
  canRemove: true,
  currentOrigin: "https://account.example.test",
};
const qr =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='220' height='220'%3E%3Crect width='220' height='220' fill='white'/%3E%3Ctext x='20' y='110'%3EQR preview%3C/text%3E%3C/svg%3E";
const scenes = {
  account: ["/account", "계정"],
  oauth: ["/account", "계정"],
  password: ["/account/password", "비밀번호 변경"],
  enroll: ["/account/2fa", "2단계 인증"],
  "enroll-passwordless": ["/account/2fa", "2단계 인증"],
  "linked-logins": ["/account/linked-logins", "연결된 로그인"],
  "linked-after": ["/account/linked-logins", "연결된 로그인"],
  "linked-removed": ["/account/linked-logins", "연결된 로그인"],
  "link-new": ["/account/linked-logins/new", "로그인 연결"],
  "link-passwordless": ["/account/linked-logins/new", "로그인 연결"],
  verify: ["/account/2fa", "2단계 인증 확인"],
  management: ["/account/2fa", "2단계 인증"],
  "management-oauth": ["/account/2fa", "2단계 인증"],
  regenerate: ["/account/2fa/backup-codes/new", "백업 코드 재발급"],
  "regenerate-oauth": ["/account/2fa/backup-codes/new", "백업 코드 재발급"],
  disable: ["/account/2fa/disable", "2단계 인증 해제"],
  "passkey-detail": ["/account/passkeys/fixture-key", "개인 노트북"],
  "passkey-new-off": ["/account/passkeys/new", "패스키 등록"],
  "passkey-new-limit": ["/account/passkeys/new", "패스키 등록"],
  "passkey-new-passwordless": ["/account/passkeys/new", "패스키 등록"],
  "passkey-long": ["/account/passkeys", "패스키"],
  "passkey-admin-long": ["/admin/users/fixture", "사용자"],
  "passkey-new": ["/account/passkeys/new", "패스키 등록"],
  "passkey-rename": ["/account/passkeys/fixture-key/edit", "패스키 이름 변경"],
  "passkey-remove": ["/account/passkeys/fixture-key", "개인 노트북"],
  "passkey-unavailable": ["/account/passkeys", "패스키"],
  "passkey-limit": ["/account/passkeys", "패스키"],
  "passkey-oauth": ["/account/passkeys", "패스키"],
  "backup-codes": ["/account/2fa", "2단계 인증"],
} as const;
const providerOptions = [{ label: "Google", value: "google" }, { label: "Keycloak", value: "keycloak" }];
const linkedAt = new Date("2026-11-02T00:00:00Z");
type Kind = keyof typeof scenes;
function AccountPage({ kind }: { kind: Kind }) {
  if (kind === "passkey-detail")
    return (
      <PasskeyDetailView
        data={{
          passkey: {
            ...row,
            createdAt: "2026-11-01T09:00:00Z",
            lastUsedAt: null,
          },
          availability: data.availability,
          currentOrigin: data.currentOrigin,
          hasPassword: true,
          canRemove: true,
        }}
      />
    );
  if (kind === "passkey-new" || kind.startsWith("passkey-new-"))
    return (
      <NewPasskeyView
        role="admin"
        data={{
          ...data,
          hasPassword: kind !== "passkey-new-passwordless",
          availability: {
            available: kind !== "passkey-new-off",
            reason: kind === "passkey-new-off" ? "insecure_origin" : null,
          },
          passkeys:
            kind === "passkey-new-limit"
              ? Array.from({ length: 10 }, (_, i) => ({
                  ...row,
                  id: String(i),
                }))
              : [],
        }}
      />
    );
  if (kind === "passkey-long" || kind === "passkey-admin-long") {
    const long = {
      ...data,
      passkeys: [
        {
          ...row,
          name: "가".repeat(64),
          unavailableHere: true,
          lastUsedAt: "2026-11-30T23:59:00Z",
        },
        { ...row, id: "long", name: "unbroken".repeat(8) },
      ],
    };
    return kind === "passkey-long" ? (
      <AccountPasskeys data={long} role="admin" />
    ) : (
      <AdminPasskeys data={long} userId="fixture" email="member@example.test" />
    );
  }

  if (kind === "account" || kind === "oauth")
    return (
      <AccountOverview
        account={{
          email: "operator@example.test",
          hasPassword: kind !== "oauth",
          totpEnabled: true,
          logins: [
            {
              providerId: "company",
              name: "회사 로그인",
              linkedAt: "2026-10-01T05:00:00Z",
            },
            { providerId: "extra", name: "보조 로그인", linkedAt: null },
          ],
        }}
        role={kind === "oauth" ? "editor" : "admin"}
      />
    );
  if (kind === "management" || kind === "management-oauth")
    return <TwoFactorManagement hasPassword={kind === "management"} />;
  const content =
    kind === "password" ? (
      <ChangePasswordForm />
    ) : kind === "enroll" || kind === "enroll-passwordless" ? (
      <TwoFactorEnroll hasPassword={kind === "enroll"} secret="FIXTURE-NOT-A-REAL-SECRET" qrDataUrl={qr} />
    ) : kind === "linked-logins" || kind === "linked-after" || kind === "linked-removed" ? (
      <>
        {kind === "linked-after" && <Banner tone="success" title="외부 로그인을 연결했습니다." />}
        <LinkedLogins hasPassword unlinkedId={kind === "linked-removed" ? "google" : undefined} rows={[
          { providerId: "github", name: "GitHub", linkedAt },
          ...providerOptions.map(({ label, value }) => ({
            providerId: value, name: label, linkedAt: kind === "linked-after" ? linkedAt : null,
          })),
        ]} />
      </>
    ) : kind === "link-new" || kind === "link-passwordless" ? (
      <LinkLoginForm hasPassword={kind === "link-new"} options={providerOptions} defaultProvider="google" />
    ) : kind === "verify" ? (
      <TwoFactorVerify />
    ) : kind === "disable" ? (
      <TwoFactorDisable />
    ) : kind.startsWith("regenerate") ? (
      <RegenerateBackupCodesForm hasPassword={kind === "regenerate"} />
    ) : kind === "passkey-rename" ? (
      <RenamePasskeyForm row={row} />
    ) : kind === "passkey-remove" ? (
      <RemovePasskeyDialog
        action={{ id: "account.passkeys.remove", args: [] }}
        id={row.id}
        name={row.name}
        onClose={() => {}}
      />
    ) : kind === "backup-codes" ? (
      <BackupCodesCard
        codes={["aaaaa-00001", "bbbbb-00002", "ccccc-00003", "ddddd-00004", "eeeee-00005", "fffff-00006", "0a1b2-c3d4e", "9f8e7-d6c5b"]}
      />
    ) : (
      <AccountPasskeys
        role="admin"
        data={{
          ...data,
          hasPassword: kind !== "passkey-oauth",
          availability: {
            available: kind !== "passkey-unavailable",
            reason: kind === "passkey-unavailable" ? "insecure_origin" : null,
          },
          passkeys:
            kind === "passkey-limit"
              ? Array.from({ length: 10 }, (_, i) => ({
                  ...row,
                  id: `key-${i}`,
                  name: `기기 ${i}`,
                }))
              : [],
        }}
      />
    );
  if (scenes[kind][0] === "/account/passkeys") return content;
  return (
    <section className={layout.page}>
      <PageHeader title={scenes[kind][1]} />
      {content}
    </section>
  );
}
const meta = {
  id: "product-account-pages",
  title: "Product/계정 설정 적용",
  component: AccountPage,
  tags: ["!autodocs"],
  parameters: { layout: "fullscreen", viewport: { options: productViewports } },
  args: { kind: "account" },
  decorators: [
    (Story, context) => (
      <ProductFrame
        path={scenes[context.args.kind][0]}
        label={scenes[context.args.kind][1]}
        role={context.args.kind === "oauth" ? "editor" : "admin"}
        storyId={context.id}
        viewport={undefined}
      >
        <Story />
      </ProductFrame>
    ),
  ],
} satisfies Meta<typeof AccountPage>;
export default meta;
type Story = StoryObj<typeof meta>;
export const Account: Story = {};
export const OAuth: Story = { args: { kind: "oauth" } };
export const Password: Story = { args: { kind: "password" } };
export const Enroll: Story = { args: { kind: "enroll" } };
export const LinkedLoginRows: Story = { args: { kind: "linked-logins" } };
export const LinkedLoginResult: Story = { args: { kind: "linked-after" } };
export const UnlinkedLoginResult: Story = { args: { kind: "linked-removed" } };
export const UnlinkedLoginResultDark: Story = { args: { kind: "linked-removed" }, globals: { theme: "dark" } };
export const LinkLogin: Story = { args: { kind: "link-new" } };
export const LinkLoginPasswordless: Story = { args: { kind: "link-passwordless" } };

function accountProofFailure(kind: "link-new" | "link-passwordless" | "enroll-passwordless", message: string, fieldError = false): Story {
  return {
    args: { kind },
    play: async ({ canvasElement }) => {
      const canvas = within(canvasElement);
      const enrolling = kind === "enroll-passwordless";
      const password = canvas.queryByLabelText("현재 비밀번호");
      const prior = window.__NWUI_PREVIEW_ACTION__;
      window.__NWUI_PREVIEW_ACTION__ = async (action, _, form) => {
        await expect(action?.id).toBe(enrolling ? "account.enableTwoFactor" : "account.startLink");
        await expect(form.get("currentPassword")).toBe(password ? "fixture" : null);
        if (enrolling) await expect(form.get("code")).toBe("123456");
        else await expect(form.get("providerId")).toBe("keycloak");
        return fieldError
          ? { ok: false, error: "입력값이 올바르지 않습니다.", fieldErrors: { currentPassword: message } }
          : { ok: false, error: message };
      };
      try {
        if (password) await userEvent.type(password, "fixture");
        if (enrolling) {
          await userEvent.type(canvas.getByLabelText("인증 앱의 6자리 코드"), "123456");
        } else {
          const provider = canvas.getByLabelText("공급자");
          await userEvent.click(provider);
          await userEvent.click(canvas.getByRole("option", { name: "Keycloak" }));
          await waitFor(() => expect(provider).toHaveTextContent("Keycloak"));
        }
        await userEvent.click(canvas.getByRole("button", { name: enrolling ? "2단계 인증 설정" : "연결" }));
        await expect(await canvas.findByRole("alert")).toHaveTextContent(message);
        if (password) await expect(password).toHaveValue("");
        if (enrolling) await expect(canvas.getByLabelText("인증 앱의 6자리 코드")).toHaveValue("123456");
        else await expect(canvas.getByLabelText("공급자")).toHaveTextContent("Keycloak");
      } finally {
        window.__NWUI_PREVIEW_ACTION__ = prior;
      }
    },
  };
}

const expiredProof = "본인 확인을 위해 로그아웃 후 다시 로그인하고 10분 안에 진행하세요.";
export const LinkLoginWrongPassword: Story = accountProofFailure("link-new", "현재 비밀번호가 올바르지 않습니다.", true);
export const LinkLoginBlocked: Story = accountProofFailure("link-new", "실패가 잦아 잠시 차단되었습니다. 15분 뒤에 다시 시도하세요.");
export const LinkLoginPasswordlessExpired: Story = accountProofFailure("link-passwordless", expiredProof);
export const EnrollPasswordlessExpired: Story = accountProofFailure("enroll-passwordless", expiredProof);
export const Verify: Story = { args: { kind: "verify" } };
export const Management: Story = { args: { kind: "management" } };
export const ManagementOAuth: Story = { args: { kind: "management-oauth" } };
export const Regenerate: Story = { args: { kind: "regenerate" } };
export const RegenerateOAuth: Story = { args: { kind: "regenerate-oauth" } };
export const Disable: Story = { args: { kind: "disable" } };
export const PasskeyNew: Story = { args: { kind: "passkey-new" } };
export const PasskeyRename: Story = { args: { kind: "passkey-rename" } };
export const PasskeyRemove: Story = { args: { kind: "passkey-remove" } };
export const PasskeyUnavailableState: Story = {
  args: { kind: "passkey-unavailable" },
};
export const PasskeyLimit: Story = { args: { kind: "passkey-limit" } };
export const PasskeyOAuth: Story = { args: { kind: "passkey-oauth" } };
export const BackupCodes: Story = { args: { kind: "backup-codes" } };

export const PasskeyDetail: Story = { args: { kind: "passkey-detail" } };
export const PasskeyNewUnavailable: Story = {
  args: { kind: "passkey-new-off" },
};
export const PasskeyNewLimit: Story = { args: { kind: "passkey-new-limit" } };
export const PasskeyNewPasswordless: Story = {
  args: { kind: "passkey-new-passwordless" },
};
export const PasskeyLongNames: Story = { args: { kind: "passkey-long" } };
export const PasskeyAdminLongNames: Story = {
  args: { kind: "passkey-admin-long" },
};
