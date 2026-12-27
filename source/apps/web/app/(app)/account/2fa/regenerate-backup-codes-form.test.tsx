import { beforeEach, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
const mocks = vi.hoisted(() => ({ state: {} as Record<string, unknown>, pending: false, action: vi.fn() }));
vi.mock("react", async original => ({ ...await original<typeof import("react")>(), useActionState: () => [mocks.state, undefined, mocks.pending] }));
vi.mock("@/lib/use-api-action", () => ({ useApiAction: mocks.action }));
vi.mock("./backup-codes-card", () => ({ BackupCodesCard: ({ codes, context }: { codes: string[]; context: string }) => <div data-context={context}>{codes.join("|")}</div> }));
import { formFieldsClassName } from "@repo/ui";
import { RegenerateBackupCodesForm } from "./regenerate-backup-codes-form";
import { TwoFactorDisable } from "./two-factor-forms";
beforeEach(() => { mocks.state = { ok: false }; mocks.pending = false; mocks.action.mockClear(); });
it("requires current password and acknowledgement of invalidating old codes", () => {
  const html = renderToStaticMarkup(<RegenerateBackupCodesForm hasPassword />);
  expect(html).toContain('name="currentPassword"');
  expect(html).toContain('type="password"');
  expect(html).toContain('autoComplete="current-password"');
  expect(html).toMatch(/type="checkbox"[^>]*required=""/);
  expect(html).not.toContain('name="code"');
  expect(mocks.action).toHaveBeenCalledWith({ id: "account.regenerateBackupCodes", args: [] });
  // What cannot be undone is a warning.
  expect(html).toMatch(/data-tone="warning"[^]*?>새로 발급하면 기존 백업 코드는 쓸 수 없습니다\.</);
  // B-05: the consequence Banner leads the form stack, outside the card.
  expect(html.indexOf("새로 발급하면 기존 백업 코드는 쓸 수 없습니다.")).toBeLessThan(html.indexOf('id="two-factor-regenerate"'));
});
it("uses exactly-six-digit authenticator proof for passwordless accounts", () => {
  const html = renderToStaticMarkup(<RegenerateBackupCodesForm hasPassword={false} />);
  expect(html).toContain('name="code"');
  expect(html).toContain('pattern="[0-9]{6}"');
  expect(html).toContain('inputMode="numeric"');
  expect(html).not.toContain('name="currentPassword"');
});
it("keeps the proof field at half the card, with the checkbox and a refusal below it", () => {
  mocks.state = { ok: false, error: "너무 많이 시도했습니다." };
  const two = `<div class="${formFieldsClassName({ columns: 2 })}">`;
  // The password, or the six digits of an account without one.
  for (const hasPassword of [true, false]) {
    const regenerate = renderToStaticMarkup(<RegenerateBackupCodesForm hasPassword={hasPassword} />);
    // The first cell of the grid is the field, and it does not ask for the full width.
    expect(regenerate.split(two)[1]).toMatch(/^<div class="[^"]*"><label[^>]*for="regenerate-proof"/);
    // The checkbox hands its props to the input, so its row needs a wide parent.
    expect(regenerate).toMatch(/<div data-wide="true"><label[^>]*>[^]*?기존 백업 코드가 모두 무효화되는 것을 확인했습니다\./);
    expect(regenerate).toMatch(/<div data-wide="true"><div[^>]*role="alert"/);
  }
  const disable = renderToStaticMarkup(<TwoFactorDisable />);
  expect(disable).toContain(two);
  expect(disable).toMatch(/<div[^>]*data-wide=""[^>]*role="alert"/);
});
it("replaces all proof inputs with the newly returned code card after success", () => {
  mocks.state = { ok: true, backupCodes: ["abcde-12345", "12345-abcde"] };
  const html = renderToStaticMarkup(<RegenerateBackupCodesForm hasPassword />);
  expect(html).toContain('data-context="regenerated"');
  expect(html).toContain("abcde-12345|12345-abcde");
  expect(html).not.toContain("<form");
  expect(html).not.toContain('type="password"');
});
it.each([true, false])("links server field errors and blocks duplicate requests while pending: %s", hasPassword => {
  const field = hasPassword ? "currentPassword" : "code";
  mocks.state = { ok: false, error: "입력값을 확인하세요.", fieldErrors: { [field]: "본인 확인 실패" } };
  mocks.pending = true;
  const html = renderToStaticMarkup(<RegenerateBackupCodesForm hasPassword={hasPassword} />);
  expect(html).toContain('aria-invalid="true"');
  expect(html).toContain("본인 확인 실패");
  expect(html).toContain('disabled=""');
  expect(html).toContain('data-pending="true"');
  expect(html).toContain("재발급 중…");
});
