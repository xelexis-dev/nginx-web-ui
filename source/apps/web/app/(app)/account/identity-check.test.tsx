import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";
import type { AccountState } from "./form-types";

const mocks = vi.hoisted(() => ({
  read: vi.fn(),
  redirect: vi.fn(() => { throw new Error("NEXT_REDIRECT"); }),
  submit: vi.fn(),
  capture: vi.fn(),
  state: { ok: false } as AccountState,
}));
vi.mock("@/lib/api-page", () => ({ readPageApi: mocks.read }));
vi.mock("@/lib/api-transport", () => ({ submitApiForm: mocks.submit }));
vi.mock("next/navigation", () => ({
  redirect: mocks.redirect,
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("react", async (original) => ({
  ...await original<typeof import("react")>(),
  useActionState: (action: unknown) => {
    mocks.capture(action);
    return [mocks.state, () => {}, false];
  },
}));

import { TwoFactorEnroll } from "./2fa/two-factor-forms";
import { LinkLoginForm } from "./linked-logins/new/link-login-form";
import LinkPage from "./linked-logins/new/page";
import { TokenForm } from "./tokens/token-form";

const options = [{ value: "primary", label: "Primary" }, { value: "secondary", label: "Secondary" }];
const forms = [
  {
    action: "account.tokens.issue",
    verb: "발급",
    node: (hasPassword: boolean) => <TokenForm kind="user" hasPassword={hasPassword} scopes={["config:read"]} basePath="/account/tokens" action={{ id: "account.tokens.issue", args: [] }} />,
  },
  {
    action: "account.startLink",
    verb: "연결",
    node: (hasPassword: boolean) => <LinkLoginForm hasPassword={hasPassword} options={options} defaultProvider="secondary" />,
  },
  {
    action: "account.enableTwoFactor",
    verb: "설정",
    node: (hasPassword: boolean) => <TwoFactorEnroll hasPassword={hasPassword} secret="fixture" qrDataUrl="data:image/png;base64," />,
  },
] as const;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.state = { ok: false };
});

it.each(forms)("$action renders the proof and posts the named password control only when applicable", async ({ action, verb, node }) => {
  const withPassword = renderToStaticMarkup(node(true));
  expect(withPassword).toContain("본인 확인");
  expect(withPassword).toMatch(/<input[^>]*type="password"[^>]*name="currentPassword"/);
  const note = `로그인 후 10분 안에만 ${verb}할 수 있습니다.`;
  expect(withPassword).not.toContain(note);
  const payload = new FormData();
  payload.set("currentPassword", "fixture");
  mocks.submit.mockResolvedValue({ result: { ok: false } });
  await mocks.capture.mock.calls[0]![0]({ ok: false }, payload);
  expect(mocks.submit).toHaveBeenCalledExactlyOnceWith({ id: action, args: [] }, payload);
  expect(payload.get("currentPassword")).toBe("fixture");

  const passwordless = renderToStaticMarkup(node(false));
  expect(passwordless).not.toContain("본인 확인");
  expect(passwordless).not.toContain('name="currentPassword"');
  expect(passwordless).toContain(note);
});

it.each(forms)("$action keeps the password error at the field and in the linked summary", ({ node }) => {
  mocks.state = {
    ok: false,
    error: "입력값이 올바르지 않습니다.",
    fieldErrors: { currentPassword: "현재 비밀번호가 올바르지 않습니다." },
  };
  const html = renderToStaticMarkup(node(true));
  expect(html).not.toContain(mocks.state.error);
  expect(html.match(/role="alert"/g)).toHaveLength(1);
  expect(html).toMatch(/role="alert"[^]*<button[^>]*>현재 비밀번호가 올바르지 않습니다\./);
  expect(html).toMatch(/본인 확인[^]*오류 1[^]*aria-invalid="true"[^]*현재 비밀번호가 올바르지 않습니다\./);
  expect(html.match(/오류 1/g)).toHaveLength(1);
});

it("marks a wrong enrolment code on its own card and lists it before the password", () => {
  const code = "코드가 올바르지 않습니다. 인증 앱의 6자리 코드를 다시 입력하세요.";
  mocks.state = {
    ok: false,
    error: "입력값이 올바르지 않습니다.",
    fieldErrors: { currentPassword: "현재 비밀번호를 입력하세요.", code },
  };
  const html = renderToStaticMarkup(<TwoFactorEnroll hasPassword secret="fixture" qrDataUrl="data:image/png;base64," />);
  expect(html.split(code)).toHaveLength(3);
  expect(html.indexOf(code)).toBeLessThan(html.indexOf("현재 비밀번호를 입력하세요."));
  expect(html).toMatch(/2 · 코드 확인[^]*오류 1[^]*본인 확인[^]*오류 1/);
  expect(html.match(/<input[^>]*name="code"[^>]*>/)?.[0]).toContain('aria-invalid="true"');
});

it.each(forms)("$action shows message-only refusals immediately before the submit bar", ({ node, verb }) => {
  mocks.state = { ok: false, error: "잠시 후 다시 시도하세요." };
  expect(renderToStaticMarkup(node(true))).toMatch(/본인 확인[^]*role="alert"[^]*잠시 후 다시 시도하세요\.[^]*<\/section>[^]*formBar/);
  const passwordless = renderToStaticMarkup(node(false));
  expect(passwordless).toMatch(/<\/section><[^>]*role="alert"[^]*잠시 후 다시 시도하세요\.[^]*formBar/);
  expect(passwordless).toContain(`로그인 후 10분 안에만 ${verb}할 수 있습니다.`);
});

const logins = [
  { providerId: "linked", name: "Linked", linkedAt: "2026-11-01T00:00:00Z" },
  ...options.map(({ value, label }) => ({ providerId: value, name: label, linkedAt: null })),
];

it.each([
  ["secondary", "secondary"],
  ["linked", "primary"],
  ["unknown", "primary"],
  [undefined, "primary"],
])("selects the right unlinked provider for ?provider=%s", async (provider, selected) => {
  mocks.read.mockResolvedValue({ hasPassword: true, logins });
  const html = renderToStaticMarkup(await LinkPage({ searchParams: Promise.resolve({ provider }) }));
  expect(html).toContain("로그인 연결");
  expect(html).toContain('aria-haspopup="listbox"');
  expect(html).not.toContain("<select");
  expect(html).toMatch(new RegExp(`<input[^>]*type="hidden"[^>]*name="providerId"[^>]*value="${selected}"`));
  expect(mocks.read).toHaveBeenCalledExactlyOnceWith("/api/ui/v1/account");
});

it("returns to linked logins when no unlinked provider remains", async () => {
  mocks.read.mockResolvedValue({ hasPassword: true, logins: logins.slice(0, 1) });
  await expect(LinkPage({ searchParams: Promise.resolve({ provider: "linked" }) })).rejects.toThrow("NEXT_REDIRECT");
  expect(mocks.redirect).toHaveBeenCalledExactlyOnceWith("/account/linked-logins");
});
