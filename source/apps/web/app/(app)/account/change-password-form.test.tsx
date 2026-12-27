import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { formFieldsClassName } from "@repo/ui";
import { divContents } from "@/lib/test-markup";
vi.mock("@/lib/use-api-action", () => ({
  useApiAction: () => async () => ({ ok: false }),
}));
const mocks = vi.hoisted(() => ({ state: { ok: false } as object }));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useActionState: () => [mocks.state, () => {}, false],
}));
import { ChangePasswordForm } from "./change-password-form";
import { TwoFactorDisable } from "./2fa/two-factor-forms";

it.each([
  ["password change", <ChangePasswordForm key="change" />],
  ["2FA removal", <TwoFactorDisable key="disable" />],
])("%s: shows the general refusal only when no field is wrong", (_name, form) => {
  const error = "입력값이 올바르지 않습니다.";
  try {
    mocks.state = { ok: false, error };
    expect(renderToStaticMarkup(form)).toContain(error);
    mocks.state = { ok: false, error, fieldErrors: { currentPassword: "현재 비밀번호를 입력하세요." } };
    const html = renderToStaticMarkup(form);
    expect(html).not.toContain(error);
    expect(html.match(/현재 비밀번호를 입력하세요\./g)).toHaveLength(2);
  } finally {
    mocks.state = { ok: false };
  }
});

it("lists wrong passwords in the order of the fields", () => {
  mocks.state = { ok: false, fieldErrors: { confirmPassword: "[3]", currentPassword: "[1]", newPassword: "[2]" } };
  const html = renderToStaticMarkup(<ChangePasswordForm />);
  mocks.state = { ok: false };
  expect([...html.matchAll(/\[(\d)\]/g)].map(([, n]) => n).join("")).toBe("123123");
});

it("stacks the three password fields in one span-6 column and keeps their names and autocomplete", () => {
  const html = renderToStaticMarkup(<ChangePasswordForm />);
  // The one-column wrapper is a direct grid item of the two-column card
  // body, so it takes span 6 (full width at ≤768).
  const nested =
    `<div class="${formFieldsClassName({ columns: 2 })}">` +
    `<div class="${formFieldsClassName({ columns: 1 })}">`;
  const column = html.indexOf(nested);
  expect(column).toBeGreaterThan(-1);
  expect(html.indexOf(nested, column + 1)).toBe(-1);
  expect(html.slice(0, column)).not.toMatch(/<input/);
  const inputs = [...divContents(html, column + nested.length).matchAll(/<input\b[^>]*>/g)].map(
    ([tag]) => [
      /\bname="([^"]+)"/.exec(tag)?.[1],
      /\bautocomplete="([^"]+)"/i.exec(tag)?.[1],
    ],
  );
  expect(inputs).toEqual([
    ["currentPassword", "current-password"],
    ["newPassword", "new-password"],
    ["confirmPassword", "new-password"],
  ]);
});

it("says that the password was changed only after it was", () => {
  expect(renderToStaticMarkup(<ChangePasswordForm />)).not.toContain("비밀번호를 변경했습니다.");
  mocks.state = { ok: true };
  expect(renderToStaticMarkup(<ChangePasswordForm />)).toContain("비밀번호를 변경했습니다.");
  mocks.state = { ok: false };
});

it("says that access tokens survive the change and links to their screen", () => {
  const html = renderToStaticMarkup(<ChangePasswordForm />);
  const text = html.replace(/<[^>]+>/g, "");
  expect(text).toContain(
    "비밀번호를 바꿔도 전에 만든 액세스 토큰은 계속 쓸 수 있습니다. 「액세스 토큰」에서 확인하고 해지하세요.",
  );
  expect(html).toMatch(/<a\b[^>]*href="\/account\/tokens"[^>]*>액세스 토큰<\/a>/);
});
