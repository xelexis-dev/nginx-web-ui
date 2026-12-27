import { beforeEach, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { BasicFormState } from "@repo/contracts";
import { buttonClassName } from "@repo/ui";
const mocks = vi.hoisted(() => ({
  state: { ok: false } as BasicFormState,
  open: false,
  pending: false,
  submit: vi.fn(),
  push: vi.fn(),
  refresh: vi.fn(),
  assign: vi.fn(),
  actions: [] as Array<
    (previous: BasicFormState, form: FormData) => Promise<BasicFormState>
  >,
}));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useState: () => [
    mocks.open,
    (value: boolean) => {
      mocks.open = value;
    },
  ],
  useActionState: (
    action: (
      previous: BasicFormState,
      form: FormData,
    ) => Promise<BasicFormState>,
  ) => {
    mocks.actions.push(action);
    return [mocks.state, vi.fn(), mocks.pending];
  },
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mocks.push, refresh: mocks.refresh }),
}));
vi.mock("@/lib/api-transport", async (original) => ({
  ...(await original<typeof import("@/lib/api-transport")>()),
  submitApiForm: mocks.submit,
}));
import {
  AdminTwoFactor,
  AdminUserResultNotice,
  ResetDialog,
} from "./admin-two-factor";
const user = {
  id: "u1",
  email: "owner@example.test",
  displayName: null,
  role: "editor" as const,
  enabled: true,
  approved: true,
  hasPassword: true,
  totpEnabled: true,
  lastSeenAt: null,
  createdAt: "2026-11-13T00:00:00Z",
};
beforeEach(() => {
  vi.clearAllMocks();
  mocks.actions.length = 0;
  mocks.state = { ok: false };
  mocks.open = false;
  mocks.pending = false;
});
it("offers reset only for another enrolled account and preserves all non-action states", () => {
  const props = { user, isSelf: false, canReset: true, passkeyCount: 2 };
  const enabled = renderToStaticMarkup(<AdminTwoFactor {...props} />);
  const reset = enabled.match(/<button[^>]*>2단계 인증 초기화<\/button>/)?.[0];
  expect(reset).toContain(`class="${buttonClassName({ variant: "dangerOutline", size: "sm" })}"`);
  const off = renderToStaticMarkup(
    <AdminTwoFactor {...props} user={{ ...user, totpEnabled: false }} />,
  );
  expect(enabled).toContain("켜짐");
  expect(off).toContain("설정 안 됨");
  expect(off).not.toContain("2단계 인증 초기화</button>");
  const self = renderToStaticMarkup(<AdminTwoFactor {...props} isSelf />);
  expect(self).toContain('href="/account/2fa"');
  expect(self).toContain(">계정 화면에서 관리</a>");
  expect(self).not.toContain("2단계 인증 초기화</button>");
  const oidc = renderToStaticMarkup(
    <AdminTwoFactor {...props} canReset={false} />,
  );
  expect(oidc).toContain(
    "외부 로그인 전용 관리자 계정은 2단계 인증을 초기화할 수 없습니다.",
  );
  expect(oidc).not.toContain("2단계 인증 초기화</button>");
  // Without an enrolment there is nothing to reset, so nothing has to be asked of another administrator.
  const nothing = renderToStaticMarkup(
    <AdminTwoFactor {...props} user={{ ...user, totpEnabled: false }} canReset={false} />,
  );
  expect(nothing).toContain("설정 안 됨");
  expect(nothing).not.toContain("외부 로그인 전용 관리자 계정");
  expect(nothing).not.toContain("비밀번호를 사용하는 관리자에게 요청하세요.");
  expect(
    renderToStaticMarkup(
      <AdminUserResultNotice message="2단계 인증을 초기화했습니다. 인증 앱 등록, 백업 코드와 패스키를 삭제하고 사용자의 로그인을 종료했습니다." />,
    ),
  ).toContain(
    "2단계 인증을 초기화했습니다. 인증 앱 등록, 백업 코드와 패스키를 삭제하고 사용자의 로그인을 종료했습니다.",
  );
});
it.each([0, 2])(
  "confirms the exact consequences and native form fields (passkeys=%i)",
  (count) => {
    const html = renderToStaticMarkup(
      <ResetDialog user={user} passkeyCount={count} onClose={vi.fn()} />,
    );
    expect(html).toContain("owner@example.test의 2단계 인증을 초기화하시겠습니까?");
    expect(html).toContain('name="id" value="u1"');
    expect(html).toContain('name="currentPassword"');
    expect(html).toMatch(/<label[^>]*>내 관리자 비밀번호/);
    expect(html).not.toContain("현재 비밀번호");
    expect(html).toContain(
      count
        ? `인증 앱 등록·백업 코드·패스키 ${count}개를 모두 삭제하고 액세스 토큰을 모두 해지합니다. 되돌릴 수 없습니다. 로그인이 막힌 계정이라면 2단계 인증을 초기화하기 전에 비밀번호부터 재설정하세요. 다른 사람이 비밀번호를 알고 있을 수 있습니다.`
        : "인증 앱 등록과 백업 코드를 모두 삭제하고 액세스 토큰을 모두 해지합니다. 되돌릴 수 없습니다. 로그인이 막힌 계정이라면 2단계 인증을 초기화하기 전에 비밀번호부터 재설정하세요. 다른 사람이 비밀번호를 알고 있을 수 있습니다.",
    );
    expect(html).not.toContain("관리자 본인의 비밀번호입니다.");
  },
);
it.each([
  { fieldErrors: { currentPassword: "내 관리자 비밀번호가 올바르지 않습니다." } },
  { error: "입력값이 올바르지 않습니다.", fieldErrors: { currentPassword: "내 관리자 비밀번호가 올바르지 않습니다." } },
  { error: "2단계 인증이 설정되어 있지 않습니다." },
  { error: "실패가 잦아 잠시 차단되었습니다. 15분 뒤에 다시 시도하세요." },
])("keeps server failures in the dialog: %o", (error) => {
  mocks.state = { ok: false, ...error };
  const html = renderToStaticMarkup(
    <ResetDialog user={user} passkeyCount={2} onClose={vi.fn()} />,
  );
  expect(html).toContain(
    "fieldErrors" in error ? error.fieldErrors?.currentPassword : error.error,
  );
  expect(html).toContain(
    "fieldErrors" in error ? 'aria-invalid="true"' : 'role="alert"',
  );
  expect(html).not.toContain("입력값이 올바르지 않습니다.");
});
it("submits the administrator proof and target without replacing the session document", async () => {
  renderToStaticMarkup(
    <ResetDialog user={user} passkeyCount={2} onClose={vi.fn()} />,
  );
  mocks.submit.mockResolvedValue({
    redirectTo: "/admin/users/u1?twoFactorReset=1",
  });
  const form = new FormData();
  form.set("id", "u1");
  form.set("currentPassword", "synthetic-password");
  await mocks.actions[0]!({ ok: false }, form);
  expect(mocks.submit).toHaveBeenCalledExactlyOnceWith(
    { id: "admin.users.resetTwoFactor", args: [] },
    form,
  );
  expect(mocks.push).toHaveBeenCalledExactlyOnceWith(
    "/admin/users/u1?twoFactorReset=1",
  );
  expect(mocks.refresh).toHaveBeenCalledOnce();
  expect(mocks.assign).not.toHaveBeenCalled();
});

it("identifies a same-named account by ID for factor reset when it has no email", () => {
  const html = renderToStaticMarkup(
    <ResetDialog
      user={{ ...user, email: null, displayName: "김하늘" }}
      passkeyCount={0}
      onClose={vi.fn()}
    />,
  );
  expect(html).toContain("김하늘 (u1)의 2단계 인증을 초기화하시겠습니까?");
});

it("locks close, cancel and submit while resetting", () => {
  mocks.pending = true;
  const html = renderToStaticMarkup(
    <ResetDialog user={user} passkeyCount={2} onClose={vi.fn()} />,
  );
  expect(html.match(/<button\b[^>]*disabled=""/g)).toHaveLength(3);
  expect(html).toContain('aria-busy="true"');
});

import { EditUserForms } from "./[id]/edit/edit-user-forms";
import { UserDetailView } from "./user-detail";
import { UserList } from "./user-list";
it("warns before password reset; the disable consequence lives only in its confirmation", () => {
  expect(renderToStaticMarkup(<EditUserForms id="u1" currentRole="editor" hasPassword />)).toContain("비밀번호를 재설정하면 이 사용자의 액세스 토큰도 모두 해지됩니다.");
  for (const html of [
    renderToStaticMarkup(<UserDetailView user={user} isSelf={false} detailActions={null} />),
    renderToStaticMarkup(<UserDetailView user={{ ...user, enabled: false }} isSelf={false} detailActions={null} />),
    renderToStaticMarkup(<UserDetailView user={user} isSelf detailActions={null} />),
  ]) {
    expect(html).not.toContain("비활성화하면");
  }
});

it.each([
  { enabled: false, approved: false, tone: "neutral", label: "비활성" },
  { enabled: true, approved: false, tone: "warning", label: "승인 대기" },
  { enabled: false, approved: true, tone: "neutral", label: "비활성" },
  { enabled: true, approved: true, tone: "success", label: "활성" },
])("shows $label in both views (enabled=$enabled, approved=$approved)", ({
  enabled,
  approved,
  tone,
  label,
}) => {
  const record = { ...user, enabled, approved };
  const html = [
    renderToStaticMarkup(
      <UserDetailView user={record} isSelf={false} detailActions={null} />,
    ),
    renderToStaticMarkup(
      <UserList
        items={[{ ...record, displayName: null, methods: "비밀번호" }]}
        selfUserId="another-user"
      />,
    ),
  ];

  for (const view of html) {
    expect(view).toMatch(
      new RegExp(`<span[^>]*data-tone="${tone}"[^>]*><span[^>]*></span>${label}</span>`),
    );
  }
});
