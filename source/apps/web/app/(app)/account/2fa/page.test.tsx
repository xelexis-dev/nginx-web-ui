import { beforeEach, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const read = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api-page", () => ({ readPageApi: read }));
vi.mock("./two-factor-forms", () => ({
  TwoFactorDisable: () => <form data-disable="" />,
  TwoFactorEnroll: ({ hasPassword }: { hasPassword: boolean }) => <form data-enroll={String(hasPassword)} />,
  TwoFactorVerify: () => <form data-verify="" />,
}));
import Page from "./page";

beforeEach(() => { read.mockReset(); });

it.each([true, false])("enrolls with pending.hasPassword=%s without reading the protected account view", async (hasPassword) => {
  read.mockResolvedValueOnce({
    enabled: false,
    pending: { secret: "fixture", otpauthUri: "otpauth://totp/test?secret=FIXTURE", hasPassword },
  });
  const html = renderToStaticMarkup(await Page());
  expect(html).toContain(`data-enroll="${hasPassword}"`);
  expect(read.mock.calls).toEqual([["/api/ui/v1/account/2fa"]]);
});

it("shows real management choices, not the disable form, for a verified enrolled account", async () => {
  read.mockResolvedValueOnce({ enabled: true, verificationRequired: false }).mockResolvedValueOnce({ hasPassword: true });
  const html = renderToStaticMarkup(await Page());
  expect(html).toMatch(/<h1[^>]*>2단계 인증<\/h1>/);
  expect(html).toContain('href="/account/2fa/backup-codes/new"');
  expect(html).toContain('href="/account/2fa/disable"');
  expect(html).not.toContain("data-disable");
  expect(read.mock.calls).toEqual([["/api/ui/v1/account/2fa"], ["/api/ui/v1/account"]]);
});

it("keeps the verification gate ahead of management and never reads the protected account view", async () => {
  read.mockResolvedValueOnce({ enabled: true, verificationRequired: true });
  const html = renderToStaticMarkup(await Page());
  expect(html).toContain("data-verify");
  expect(html).not.toContain("backup-codes/new");
  expect(read).toHaveBeenCalledTimes(1);
});

it("lets OAuth-only accounts regenerate using an authenticator without offering a password-only disable form", async () => {
  read.mockResolvedValueOnce({ enabled: true, verificationRequired: false }).mockResolvedValueOnce({ hasPassword: false });
  const html = renderToStaticMarkup(await Page());
  expect(html).toContain('href="/account/2fa/backup-codes/new"');
  expect(html).not.toContain('href="/account/2fa/disable"');
  expect(html).toContain("관리자");
});

it("offers the disable page to password accounts and reset guidance to OAuth-only accounts", async () => {
  for (const hasPassword of [true, false]) {
    read.mockResolvedValueOnce({ enabled: true, verificationRequired: false }).mockResolvedValueOnce({ hasPassword });
    const html = renderToStaticMarkup(await Page());
    expect(html.includes("관리자에게 2단계 인증 초기화를 요청하세요.")).toBe(!hasPassword);
    expect(html.includes('href="/account/2fa/disable"')).toBe(hasPassword);
  }
});
