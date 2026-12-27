import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
const api = vi.hoisted(() => ({ view: vi.fn(), options: vi.fn() }));
vi.mock("@/lib/api-client", async (original) => ({
  ...(await original<typeof import("@/lib/api-client")>()),
  apiRead: api.view,
  readAuthOptions: api.options,
  readSession: async () => ({ user: { role: "admin" } }),
}));

const read = vi.fn();
vi.mock("@/lib/api-page", () => ({ readPageApi: read }));

vi.mock("./change-password-form", () => ({ ChangePasswordForm: () => null }));
vi.mock("./linked-logins", () => ({ LinkedLogins: () => null }));

const { ApiRequestError } = await import("@/lib/api-client");
const { default: AccountPage } = await import("./page");
const { default: PasskeysPage } = await import("./passkeys/page");
const { default: LinkedLoginsPage } = await import("./linked-logins/page");
const { default: AccountTabsSlot } = await import("../@accountTabs/[...path]/page");

async function render(): Promise<string> {
  return renderToStaticMarkup(await AccountPage());
}

beforeEach(() => {
  vi.clearAllMocks();
  read.mockImplementation((path: string) =>
    path.endsWith("/passkeys")
      ? {
          passkeys: [],
          availability: { available: true, reason: null },
          currentOrigin: "https://account.example.test",
          hasPassword: true,
          canRemove: true,
        }
      : {
          email: "me@example.com",
          hasPassword: true,
          totpEnabled: false,
          logins: [],
        },
  );
});

describe("account composition", () => {
  it("keeps the account overview focused on password and 2FA", async () => {
    const html = await render();
    expect(html).toContain("비밀번호와 2단계 인증");
    expect(html).toContain('aria-label="2단계 인증 설정"');
    expect(html).toContain(">admin</span>");
    expect(read).toHaveBeenCalledExactlyOnceWith("/api/ui/v1/account");
  });

  it.each([
    [[], "/account"],
    [["passkeys", "new"], "/account/passkeys"],
    [["passkeys", "key", "edit"], "/account/passkeys"],
    [["2fa", "disable"], "/account"],
    [["linked-logins"], "/account/linked-logins"],
    [["tokens", "token"], "/account/tokens"],
  ])("shows four route tabs and selects the parent for %o", async (subpath, activeHref) => {
    api.view.mockResolvedValue({ logins: [{ providerId: "oidc", name: "Company" }] });
    const html = renderToStaticMarkup(await AccountTabsSlot({ params: Promise.resolve({ path: ["account", ...subpath] }) }));
    expect(html).toMatch(/<a[^>]*href="\/account"[^>]*>계정<\/a>/);
    expect(html).toContain("연결된 로그인");
    expect(html.match(/<a\b/g)).toHaveLength(4);
    expect(html).toMatch(new RegExp(`<a(?=[^>]*aria-current="page")(?=[^>]*href="${activeHref}")[^>]*>`));
    expect(html.match(/aria-current="page"/g)).toHaveLength(1);
  });

  it("hides the linked login tab with no enabled providers and reads options only on account routes", async () => {
    expect(await AccountTabsSlot({ params: Promise.resolve({ path: ["audit"] }) })).toBeNull();
    expect(api.view).not.toHaveBeenCalled();
    api.view.mockResolvedValue({ logins: [] });
    const html = renderToStaticMarkup(await AccountTabsSlot({ params: Promise.resolve({ path: ["account"] }) }));
    expect(html.match(/<a\b/g)).toHaveLength(3);
    expect(html).not.toContain("연결된 로그인");
  });

  it("keeps the 2FA tabs during pending proof", async () => {
    api.view.mockRejectedValueOnce(new ApiRequestError(403, "two_factor_required", "Proof required"));
    api.options.mockResolvedValue({ providers: [{ id: "oidc", name: "Company" }] });
    const html = renderToStaticMarkup(await AccountTabsSlot({ params: Promise.resolve({ path: ["account", "2fa"] }) }));
    expect(html).toContain("연결된 로그인");
    expect(html).toMatch(/aria-current="page"[^>]*>계정</);
  });

  it("shows the deletion result and primary registration link on the passkeys route", async () => {
    const html = renderToStaticMarkup(await PasskeysPage({ searchParams: Promise.resolve({ removed: "1" }) }));
    expect(html).toContain("패스키를 삭제했습니다. 이 계정의 다른 세션은 모두 로그아웃했습니다.");
    expect(html).toMatch(/<a(?=[^>]*nwui-btn-primary)[^>]*href="\/account\/passkeys\/new"/);
  });

  it("claims no sign-out on linked logins without a result", async () => {
    read.mockResolvedValueOnce({
      hasPassword: true,
      logins: [{ providerId: "oidc", name: "Company", linkedAt: null }],
    });
    const html = renderToStaticMarkup(await LinkedLoginsPage({ searchParams: Promise.resolve({}) }));
    expect(html).not.toContain("로그아웃했습니다");
  });

  it("redirects the linked-logins route when the linked-login tab has no enabled providers", async () => {
    await expect(LinkedLoginsPage({ searchParams: Promise.resolve({}) })).rejects.toThrow("redirect:/account");
  });

  it.each([
    [{ linked: "1", unlinked: "1", provider: "oidc" }, "외부 로그인을 연결했습니다."],
    [{ unlinked: "0", error: "link-failed" }, "외부 로그인을 연결하지 못했습니다. 다시 시도하세요."],
    [{ error: "last-method" }, "마지막 남은 로그인 방법은 해제할 수 없습니다. 먼저 다른 방법을 추가하세요."],
    [{ error: "link-failed" }, "외부 로그인을 연결하지 못했습니다. 다시 시도하세요."],
    [{ error: "already-linked" }, "이 외부 계정은 이미 다른 계정에 연결되어 있습니다."],
  ])("renders one redirect result on linked logins for %o", async (query, message) => {
    read.mockResolvedValueOnce({
      hasPassword: true,
      logins: [{ providerId: "oidc", name: "Company", linkedAt: null }],
    });
    const html = renderToStaticMarkup(await LinkedLoginsPage({ searchParams: Promise.resolve(query) }));
    expect(html).toContain(message);
    expect(html.split(message)).toHaveLength(2);
  });
});

vi.mock("next/navigation", () => ({
  redirect: (path: string) => {
    throw new Error(`redirect:${path}`);
  },
}));
const { default: PasswordPage } = await import("./password/page");
it("gives password-backed users a separate password page and account link", async () => {
  const html = await render();
  expect(html).toContain('href="/account/password"');
  expect(renderToStaticMarkup(await PasswordPage())).toContain("비밀번호 변경");
  expect(read).toHaveBeenLastCalledWith("/api/ui/v1/account");
});
it("keeps OAuth-only users out of the password route", async () => {
  read.mockResolvedValue({
    email: "oauth@example.test",
    hasPassword: false,
    totpEnabled: false,
    logins: [],
  });
  await expect(PasswordPage()).rejects.toThrow("redirect:/account");
});
