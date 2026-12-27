import { beforeEach, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { WebhookFormState } from "./form-types";

const mocks = vi.hoisted(() => ({ actions: [] as Array<(state: WebhookFormState, form: FormData) => Promise<WebhookFormState>>, submit: vi.fn(), push: vi.fn(), refresh: vi.fn(), states: [] as WebhookFormState[] }));
vi.mock("react", async original => ({
  ...await original<typeof import("react")>(),
  useActionState: (action: (state: WebhookFormState, form: FormData) => Promise<WebhookFormState>, initial: WebhookFormState) => {
    if (typeof action !== "function") throw new Error("Browser callback required");
    mocks.actions.push(action);
    return [mocks.states.shift() ?? initial, () => undefined, false];
  },
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: mocks.push, refresh: mocks.refresh }) }));
vi.mock("@/lib/api-transport", () => ({ submitApiForm: mocks.submit }));
vi.mock("./actions", () => { throw new Error("Server Actions must not enter browser forms"); });

import { WebhookForm } from "./webhook-form";
import { WebhookDetailActions } from "./[id]/detail-actions";
import { MailRecipientForm } from "../mail/recipient-form";
import { MailRecipientDetailActions } from "../mail/[id]/detail-actions";
import { SmtpForm } from "../../settings/smtp/smtp-form";

const defaults = { id: "w1", editRevision: "w1:42", name: "Ops", enabled: true, format: "generic" as const, events: ["cert.issued"], bodyTemplate: "" };
beforeEach(() => { vi.clearAllMocks(); mocks.actions.length = 0; mocks.states.length = 0; });

it.each(["create", "edit"] as const)("webhook %s routes save and test through the API without losing validation errors", async mode => {
  const html = renderToStaticMarkup(<WebhookForm mode={mode} defaults={defaults} maskedUrl="https://hooks.example/••••" storedHeaderNames={["Authorization"]} />);
  expect(html).toContain(`name="url" value="${mode === "edit" ? "__keep__" : ""}"`);
  expect(html).toContain("이 Webhook으로 보내기");
  expect(html).toMatch(/<label[^>]*for="wh-url"[^>]*>Webhook 주소/);
  expect(html.includes('name="editRevision" value="w1:42"')).toBe(mode === "edit");
  const result = { ok: false, fieldErrors: { url: "올바른 주소를 입력하세요." } };
  mocks.submit.mockResolvedValue({ result });
  const form = new FormData(); form.set("id", "w1"); form.set("url", "__keep__");
  for (const action of mocks.actions) expect(await action({ ok: false }, form)).toBe(result);
  expect(mocks.submit.mock.calls.map(call => call[0])).toEqual([
    { id: mode === "create" ? "admin.webhooks.create" : "admin.webhooks.update", args: [] },
    { id: "admin.webhooks.test", args: [] },
  ]);
  expect(mocks.push).not.toHaveBeenCalled();
});

it("detail delete follows the API redirect and test keeps the stored URL", async () => {
  const html = renderToStaticMarkup(<WebhookDetailActions id="w1" editRevision="w1:42" format="generic" bodyTemplate={null} />);
  expect(html).toContain('name="url" value="__keep__"');
  expect(html).toContain(">이 Webhook을 삭제하시겠습니까?<");
  expect(html.match(/name="editRevision"/g)).toHaveLength(1);
  expect(html).toContain('name="editRevision" value="w1:42"');
  mocks.submit.mockResolvedValueOnce({ result: { ok: true, message: "전송했습니다." } }).mockResolvedValueOnce({ redirectTo: "/admin/notifications/webhooks", refresh: true });
  const form = new FormData(); form.set("id", "w1");
  for (const action of mocks.actions) await action({ ok: false }, form);
  expect(mocks.submit.mock.calls.map(call => call[0].id)).toEqual(["admin.webhooks.test", "admin.webhooks.delete"]);
  expect(mocks.push).toHaveBeenCalledWith("/admin/notifications/webhooks");
  expect(mocks.refresh).toHaveBeenCalledOnce();
});

it("save errors remain visible alongside a successful test", () => {
  mocks.states.push({ ok: false, error: "API 서버에 연결하지 못했습니다." }, { ok: true, message: "테스트 전송 완료" });
  const html = renderToStaticMarkup(<WebhookForm mode="edit" defaults={defaults} maskedUrl="https://hooks.example/••••" />);
  expect(html).toContain("API 서버에 연결하지 못했습니다.");
  expect(html).toContain("테스트 전송 완료");
});

it("a refused test send says so in its own line", () => {
  const states = [{ ok: false, error: "저장할 수 없습니다." }, { ok: false, error: "보낼 수 없습니다." }];
  for (const form of [
    <WebhookForm key="webhook" mode="edit" defaults={defaults} maskedUrl="https://hooks.example/••••" />,
    <MailRecipientForm key="mail" mode="edit" defaults={{ id: "m1", label: "Ops", address: "ops@example.test", enabled: true, events: ["cert.issued"] }} smtpReady />,
  ]) {
    mocks.states.push(...states);
    const text = renderToStaticMarkup(form).replaceAll("<!-- -->", "");
    expect(text).toContain("저장 실패: 저장할 수 없습니다.");
    expect(text).toContain("테스트 발송 실패: 보낼 수 없습니다.");
  }
});

it.each(["create", "edit"] as const)("mail recipient %s submits separate save and test commands", async mode => {
  renderToStaticMarkup(<MailRecipientForm mode={mode} defaults={{ id: "m1", label: "Ops", address: "ops@example.test", enabled: true, events: ["cert.issued"] }} smtpReady />);
  const result = { ok: false, fieldErrors: { address: "주소를 확인하세요." } };
  mocks.submit.mockResolvedValue({ result });
  const form = new FormData(); form.set("address", "invalid");
  for (const action of mocks.actions) expect(await action({ ok: false }, form)).toBe(result);
  expect(mocks.submit.mock.calls.map(call => call[0])).toEqual([
    { id: mode === "create" ? "admin.mailRecipients.create" : "admin.mailRecipients.update", args: [] },
    { id: "admin.mailRecipients.test", args: [] },
  ]);
});

it("mail detail uses the API for test and delete", async () => {
  const html = renderToStaticMarkup(<MailRecipientDetailActions id="m1" address="ops@example.test" />);
  expect(html).toContain('name="address" value="ops@example.test"');
  mocks.submit.mockResolvedValue({ result: { ok: true }, refresh: true });
  for (const action of mocks.actions) await action({ ok: false }, new FormData());
  expect(mocks.submit.mock.calls.map(call => call[0].id)).toEqual(["admin.mailRecipients.test", "admin.mailRecipients.delete"]);
});

it("names the SMTP screen as the menu does and links to it", () => {
  const link = '「<a[^>]*href="/admin/settings/smtp"[^>]*>사이트 설정 › SMTP 설정</a>」';
  const recipient = { id: "m1", label: "Ops", address: "ops@example.test", enabled: true, events: ["cert.issued"] };
  const refused = "메일을 보낼 수 없습니다. 「사이트 설정 › SMTP 설정」을 먼저 마치세요.";
  const problem = (text: string) => renderToStaticMarkup(<MailRecipientForm mode="edit" defaults={recipient} smtpReady={false} smtpProblem={text} />);

  expect(problem("SMTP가 설정되지 않았습니다. 「사이트 설정 › SMTP 설정」에서 설정하세요."))
    .toMatch(new RegExp(`메일이 나가지 않습니다\\. SMTP가 설정되지 않았습니다\\. ${link}에서 설정하세요\\.`));
  expect(problem("저장된 SMTP 비밀번호를 열 수 없습니다. 비밀번호를 다시 입력하세요."))
    .toContain("메일이 나가지 않습니다. 저장된 SMTP 비밀번호를 열 수 없습니다. 비밀번호를 다시 입력하세요.");

  mocks.states.push({ ok: false }, { ok: false, error: refused });
  expect(renderToStaticMarkup(<MailRecipientForm mode="edit" defaults={recipient} smtpReady />)).toMatch(new RegExp(`메일을 보낼 수 없습니다\\. ${link}을 먼저 마치세요\\.`));
  mocks.states.push({ ok: false, error: refused });
  expect(renderToStaticMarkup(<MailRecipientDetailActions id="m1" address="ops@example.test" />)).toMatch(new RegExp(`메일을 보낼 수 없습니다\\. ${link}을 먼저 마치세요\\.`));
});

it("SMTP retains stored passwords as an opaque marker and separates connection test from saving", async () => {
  const html = renderToStaticMarkup(<SmtpForm defaults={{ enabled: true, host: "smtp.example.test", port: 587, secure: false, username: "ops", fromEmail: "nginx@example.test", fromName: "Nginx", rejectUnauthorized: true }} hasStoredPassword />);
  expect(html).toContain('name="password" value="__keep__"');
  mocks.submit.mockResolvedValue({ result: { ok: false, error: "SMTP 연결 실패" } });
  const form = new FormData(); form.set("password", "__keep__");
  for (const action of mocks.actions) expect(await action({ ok: false }, form)).toEqual({ ok: false, error: "SMTP 연결 실패" });
  expect(mocks.submit.mock.calls.map(call => call[0])).toEqual([{ id: "admin.smtp.update", args: [] }, { id: "admin.smtp.test", args: [] }]);
});
