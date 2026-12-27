import { isValidElement, useState, type ReactElement, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { formFieldsClassName } from "@repo/ui";
import { FormErrors } from "@/components/form-errors";
import { divContents } from "@/lib/test-markup";
import AdminNotFound from "./not-found";
import { EditUserForms } from "./users/[id]/edit/edit-user-forms";
import { UserForm } from "./users/user-form";
import { BaseUrlForm } from "./settings/general/base-url-form";
import { MetricsForm } from "./settings/general/metrics-form";
import { SmtpForm } from "./settings/smtp/smtp-form";
import { ProviderForm } from "./oauth/provider-form";
import { MailRecipientForm } from "./notifications/mail/recipient-form";
import { WebhookForm } from "./notifications/webhooks/webhook-form";

const formState = vi.hoisted(() => ({
  error: undefined as string | undefined,
  fieldErrors: undefined as Record<string, string> | undefined,
}));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useActionState: (_action: unknown, initial: object) => [
    formState.error ? { ...initial, ...formState } : initial,
    () => {},
    false,
  ],
}));

vi.mock("@/lib/use-api-action", () => ({
  useApiAction: () => async () => ({ ok: false }),
}));

const smtp = {
  enabled: true, host: "smtp.example.test", port: 587, secure: false, username: "",
  fromEmail: "", fromName: "", rejectUnauthorized: true,
};
const webhook = { name: "", enabled: true, format: "generic" as const, events: [], bodyTemplate: "" };

vi.mock("next/navigation", async (original) => ({
  ...(await original<typeof import("next/navigation")>()),
  usePathname: () => "/admin/users/missing",
}));

type Control = { label?: ReactNode; children?: ReactNode | ((control: object) => ReactNode); onChange: (event: object) => void };

/** The control with this label in a form that was called as a function, to be used as a person would. */
function labelled(node: ReactNode, label: string): Control | undefined {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = labelled(child, label);
      if (found) return found;
    }
  }
  if (!isValidElement<Control>(node)) return undefined;
  const { children } = node.props;
  return node.props.label === label ? node.props : labelled(typeof children === "function" ? children({}) : children, label);
}

describe("admin independent forms and error summary", () => {
  it("keeps user edit submissions independent and omits the OAuth-only password form", () => {
    for (const hasPassword of [true, false]) {
      const html = renderToStaticMarkup(
        <EditUserForms
          id="user-id"
          currentRole="editor"
          hasPassword={hasPassword}
        />,
      );
      expect(html.match(/<form\b/g)).toHaveLength(hasPassword ? 2 : 1);
      expect(html.match(/type="submit"/g)).toHaveLength(hasPassword ? 2 : 1);
      expect(html).not.toContain("nwui-btn-primary");
      expect(html).not.toContain("formBar");
      expect(html).toContain('name="id" value="user-id"');
      expect(html).not.toContain(">취소<");
      expect(html.includes(">비밀번호 재설정</h2>")).toBe(hasPassword);
      expect(html.includes('name="password"')).toBe(hasPassword);
      expect(
        html.includes(
          "외부 로그인 전용 계정이라 비밀번호를 재설정할 수 없습니다.",
        ),
      ).toBe(!hasPassword);
    }
  });
  it("puts the user password fields one per row in a span-6 column, keeping field order", () => {
    const two = `<div class="${formFieldsClassName({ columns: 2 })}">`;
    const one = `<div class="${formFieldsClassName({ columns: 1 })}">`;
    const namesIn = (html: string, contentStart: number) =>
      [...divContents(html, contentStart).matchAll(/<input\b[^>]*\bname="([^"]+)"/g)].map(
        ([, name]) => name,
      );
    // The one-column wrapper is a direct grid item of the two-column card body, so it takes span 6.
    const edit = renderToStaticMarkup(
      <EditUserForms id="user-id" currentRole="editor" hasPassword />,
    );
    const editWrapper = `${two}<input type="hidden" name="id" value="user-id"/>${one}`;
    const editColumn = edit.indexOf(editWrapper);
    expect(editColumn).toBeGreaterThan(-1);
    expect(edit.split(one)).toHaveLength(2);
    expect(namesIn(edit, editColumn + editWrapper.length)).toEqual([
      "password",
      "confirmPassword",
    ]);
    // The 새 사용자 card is one column as a whole, in the existing order.
    const create = renderToStaticMarkup(<UserForm />);
    const createColumn = create.indexOf(two + one);
    expect(createColumn).toBeGreaterThan(-1);
    expect(create.split(one)).toHaveLength(2);
    expect(create.slice(0, createColumn)).not.toMatch(/<input\b/);
    expect(namesIn(create, createColumn + two.length + one.length)).toEqual([
      "email",
      "password",
      "confirmPassword",
      "role",
    ]);
  });
  it("says under the role of a new user, and to a screen reader, what a viewer reads in the logs", () => {
    const create = renderToStaticMarkup(<UserForm />);
    expect(create).toMatch(/<div[^>]* id="user-role-hint"[^>]*>viewer도 로그에서 모든 사이트의 요청 주소를 볼 수 있습니다\.<\/div>/);
    expect(create).toMatch(/<button[^>]* aria-describedby="user-role-hint"/);
    expect(renderToStaticMarkup(<EditUserForms id="user-id" currentRole="viewer" hasPassword />)).not.toContain("viewer도 로그에서");
  });
  it("renders full-width error alerts for user creation, role changes and password resets", () => {
    formState.error = "저장하지 못했습니다.";
    try {
      const create = renderToStaticMarkup(<UserForm />);
      const edit = renderToStaticMarkup(
        <EditUserForms id="user-id" currentRole="editor" hasPassword />,
      );
      const alert = /<div(?=[^>]*data-wide="")(?=[^>]*role="alert")[^>]*>/g;
      expect(create.match(alert)).toHaveLength(1);
      expect(edit.match(alert)).toHaveLength(2);
    } finally {
      formState.error = undefined;
    }
  });

  it.each([
    ["user", <UserForm key="user" />, "email"],
    ["user password", <EditUserForms key="edit" id="u" currentRole="editor" hasPassword />, "password"],
    ["provider", <ProviderForm key="provider" mode="create" />, "issuer"],
    ["base URL", <BaseUrlForm key="base" defaultValue="" />, "publicBaseUrl"],
    ["metrics", <MetricsForm key="metrics" defaultRetentionDays="" defaultExcludedHosts="" />, "metricsRetentionDays"],
    ["SMTP", <SmtpForm key="smtp" defaults={smtp} hasStoredPassword />, "password"],
    ["mail", <MailRecipientForm key="mail" mode="create" smtpReady defaults={{ label: "", address: "", enabled: true, events: [] }} />, "address"],
    ["webhook", <WebhookForm key="webhook" mode="create" defaults={webhook} />, "url"],
  ])("%s: a wrong field is told by the summary and the field, not by a second alert", (_name, form, field) => {
    formState.error = "입력값이 올바르지 않습니다.";
    try {
      expect(renderToStaticMarkup(form)).toContain("입력값이 올바르지 않습니다.");
      formState.fieldErrors = { [field]: "칸 오류" };
      const html = renderToStaticMarkup(form);
      expect(html).not.toContain("입력값이 올바르지 않습니다.");
      expect(html).toMatch(/data-form-error-summary[^>]*>.*?칸 오류/);
      expect(html).toMatch(/<p[^>]* id="[^"]*-error"[^>]*>.*?칸 오류<\/p>/);
    } finally {
      formState.error = undefined;
      formState.fieldErrors = undefined;
    }
  });

  it.each([
    ["base URL", <BaseUrlForm key="base" defaultValue="" />, ["저장"]],
    ["metrics", <MetricsForm key="metrics" defaultRetentionDays="" defaultExcludedHosts="" />, ["저장"]],
    ["SMTP", <SmtpForm key="smtp" defaults={smtp} hasStoredPassword />, ["저장", "연결 확인"]],
  ] as const)("%s: names what failed and the reason with a colon between them", (_name, form, actions) => {
    formState.error = "거절 이유";
    try {
      const html = renderToStaticMarkup(form).replaceAll("<!-- -->", "");
      for (const action of actions) expect(html).toContain(`${action} 실패: 거절 이유`);
      expect(html).not.toContain("실패 —");
    } finally {
      formState.error = undefined;
    }
  });

  it("writes help below the field, not inside it", () => {
    const tag = (html: string, id: string) => new RegExp(`<input[^>]*id="${id}"[^>]*>`).exec(html)?.[0];
    const metrics = renderToStaticMarkup(<MetricsForm defaultRetentionDays="" defaultExcludedHosts="" />);
    expect(metrics).toMatch(/id="metrics-retention-days-hint"[^>]*>비우면 무제한</);
    expect(tag(metrics, "metrics-retention-days")).not.toContain("placeholder");

    const stored = renderToStaticMarkup(<SmtpForm defaults={smtp} hasStoredPassword />);
    expect(stored).toMatch(/id="smtp-password-hint"[^>]*>저장된 비밀번호가 있습니다\. 바꿀 때만 입력하세요\.</);
    const none = renderToStaticMarkup(<SmtpForm defaults={smtp} hasStoredPassword={false} />);
    expect(none).not.toContain("smtp-password-hint");
    for (const html of [stored, none]) expect(tag(html, "smtp-password")).not.toContain("placeholder");

    const edit = renderToStaticMarkup(<WebhookForm mode="edit" defaults={webhook} maskedUrl="https://hooks.example.test/…" />);
    expect(edit).toMatch(/id="wh-url-hint"[^>]*>저장된 주소\(https:\/\/hooks\.example\.test\/…\)가 있습니다\. 바꿀 때만 입력하세요\.</);
    expect(tag(edit, "wh-url")).not.toContain("placeholder");
    const create = renderToStaticMarkup(<WebhookForm mode="create" defaults={webhook} />);
    expect(create).not.toContain("wh-url-hint");
    expect(tag(create, "wh-url")).toContain('placeholder="https://discord.com/api/webhooks/…"');
  });

  it.each([
    ["the field can be used again", false, ""],
    ["a password stored after it is kept", true, "__keep__"],
  ])("SMTP: after 「저장된 비밀번호 지우기」 is saved, %s", (_case, storedAgain, sent) => {
    // The form's hooks run in this component, so its state outlives the page's new answer as it does in the browser.
    function Page() {
      const [step, setStep] = useState(0);
      const form = SmtpForm({ defaults: smtp, hasStoredPassword: step !== 1 });
      if (step === 0) {
        const draw = labelled(form, "비밀번호")!.children as (control: object) => ReactElement<{ children: ReactElement<Control>[] }>;
        draw({}).props.children[0]!.props.onChange({ target: { value: "typed-before" } });
        labelled(form, "저장된 비밀번호 지우기")!.onChange({ target: { checked: true } });
        setStep(1);
      } else if (step === 1 && storedAgain) setStep(2);
      return form;
    }
    const html = renderToStaticMarkup(<Page />);
    expect(/<input[^>]*id="smtp-password"[^>]*>/.exec(html)?.[0]).not.toContain("disabled");
    expect(html).toContain(`<input type="hidden" name="password" value="${sent}"/>`);
    expect(html).not.toContain("typed-before");
    expect(html.includes("저장된 비밀번호 지우기")).toBe(storedAgain);
    expect(html).not.toMatch(/<input[^>]*type="checkbox"[^>]*checked/);
  });

  it("keeps general settings as two secondary forms with the original defaults", () => {
    const html = renderToStaticMarkup(
      <>
        <BaseUrlForm defaultValue="https://example.test" />
        <MetricsForm
          defaultRetentionDays="30"
          defaultExcludedHosts="admin.example.test"
        />
      </>,
    );
    expect(html.match(/<form\b/g)).toHaveLength(2);
    expect(html.match(/type="submit"/g)).toHaveLength(2);
    expect(html).not.toContain("nwui-btn-primary");
    expect(html).not.toContain("formBar");
    expect(html).toContain('name="publicBaseUrl"');
    expect(html).toContain('value="https://example.test"');
    expect(html).toContain('name="metricsRetentionDays"');
    expect(html).toContain('value="30"');
    expect(html).toContain("admin.example.test");
  });
  it("links all nonempty validation messages without rendering an empty alert", () => {
    expect(renderToStaticMarkup(<FormErrors />)).toBe("");
    const html = renderToStaticMarkup(
      <FormErrors
        errors={{ email: "이메일 오류", role: "역할 오류", empty: "" }}
      />,
    );
    expect(html).toContain('role="alert"');
    expect(html.match(/type="button"/g)).toHaveLength(2);
    expect(html).toContain("이메일 오류");
    expect(html).toContain("역할 오류");
    expect(html).not.toContain('type="submit"');
  });
  it.each([
    [<UserForm key="user" />, ["email", "password", "confirmPassword", "role"]],
    [<ProviderForm key="provider" mode="create" />, ["id", "name", "issuer", "clientId", "clientSecret", "sortOrder"]],
    [<MetricsForm key="metrics" defaultRetentionDays="" defaultExcludedHosts="" />, ["metricsRetentionDays", "metricsExcludedHosts"]],
    [<SmtpForm key="smtp" defaults={smtp} hasStoredPassword={false} />, ["host", "port", "password", "fromEmail"]],
    [<MailRecipientForm key="mail" mode="create" smtpReady defaults={{ label: "", address: "", enabled: true, events: [] }} />, ["address", "events"]],
    [<WebhookForm key="webhook" mode="create" defaults={webhook} />, ["name", "url", "headers", "bodyTemplate", "events"]],
  ])("lists wrong fields in the order of the screen, not of the API (%#)", (form, order) => {
    formState.error = "입력값이 올바르지 않습니다.";
    formState.fieldErrors = Object.fromEntries([...order].sort().map((name) => [name, `[${name}]`]));
    try {
      const html = renderToStaticMarkup(form);
      const messages = [...html.matchAll(/\[(\w+)\]/g)].map(([, name]) => name);
      // The list comes first, then the message of each field.
      expect(messages.slice(0, order.length)).toEqual(order);
      expect(messages.slice(order.length)).toEqual(order);
    } finally {
      formState.error = undefined;
      formState.fieldErrors = undefined;
    }
  });
});

it("returns from an admin 404 to the admin dashboard", () => {
  const html = renderToStaticMarkup(<AdminNotFound />);
  expect(html).toMatch(/<a(?=[^>]*href="\/admin")[^>]*>대시보드로 가기<\/a>/);
});
