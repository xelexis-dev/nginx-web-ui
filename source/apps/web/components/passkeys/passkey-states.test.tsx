import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { BasicFormState } from "@repo/contracts";
import { FormStack, buttonClassName, formFieldsClassName } from "@repo/ui";
import type { PasskeyListView } from "@/lib/passkey-api";
import type { useFormErrorFocus } from "@/lib/use-form-error-focus";
const mocks = vi.hoisted(() => ({
  phase: "idle",
  supported: true,
  result: {} as Partial<BasicFormState>,
  state: { ok: false } as BasicFormState,
}));
vi.mock("@/lib/passkey-client", () => ({
  usePasskeyCeremony: () => ({ ...mocks, submit: vi.fn(), cancel: vi.fn() }),
}));
const focus = vi.hoisted(() => ({}) as { state?: unknown; options?: Parameters<typeof useFormErrorFocus>[1] });
vi.mock("@/lib/use-form-error-focus", async (original) => {
  const actual = await original<typeof import("@/lib/use-form-error-focus")>();
  return {
    ...actual,
    useFormErrorFocus: (...args: Parameters<typeof useFormErrorFocus>) => {
      [focus.state, focus.options] = args;
      return actual.useFormErrorFocus(...args);
    },
  };
});
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useActionState: () => [mocks.state, () => {}, false],
}));
import { AccountPasskeys } from "./passkey-list";
import { RegisterPasskeyForm, RenamePasskeyForm } from "./passkey-forms";
import { RemovePasskeyDialog } from "./remove-passkey-dialog";
import { NewPasskeyView } from "@/app/(app)/account/passkeys/new-passkey";
import { PasskeyDetailView } from "@/app/(app)/account/passkeys/passkey-detail";
import { LinkedLogins } from "@/app/(app)/account/linked-logins";
import { AdminPasskeys } from "./admin-passkeys";
import { LoginScreen } from "../auth/login-screen";

const row = {
  id: "key-1",
  name: "개인 노트북",
  origin: "https://admin.example.test:8443",
  address: "admin.example.test:8443",
  rpId: "admin.example.test",
  createdAt: "2026-12-02T02:04:23Z",
  lastUsedAt: null,
  backupEligible: true,
  backupState: true,
  unavailableHere: true,
};
const data = (): PasskeyListView => ({
  passkeys: [row],
  availability: { available: true, reason: null },
  currentOrigin: "https://admin.example.test",
  currentAddress: "admin.example.test",
  hasPassword: true,
  canRemove: true,
});
const html = (element: ReactNode) => renderToStaticMarkup(element);
beforeEach(() => {
  mocks.phase = "idle";
  mocks.supported = true;
  mocks.result = {};
  mocks.state = { ok: false };
});

describe("account list", () => {
  it("keeps address-unavailable rows and removal links, hiding only badges and registration", () => {
    const value = data();
    value.availability = { available: false, reason: "ip_host" };
    const output = html(<AccountPasskeys data={value} />);
    expect(output).toContain('href="/account/passkeys/key-1"');
    expect(output).toContain("admin.example.test:8443");
    expect(output).toContain("이 주소에서 사용 불가");
    expect(output).not.toContain('href="/account/passkeys/new"');
    expect(output).toContain('data-narrow="stacked"');
    expect(output).toContain('data-density="comfortable"');
    expect(output).toMatch(/<td[^>]*data-wrap=""[^>]*data-label="최근 사용">/);
  });
  it("uses the API's unavailableHere, not browser location, and keeps backup state on detail only", () => {
    const value = data();
    value.passkeys = [{ ...row, unavailableHere: false }];
    expect(html(<AccountPasskeys data={value} />)).not.toContain(
      "이 주소에서 사용 불가",
    );
    const output = html(<AccountPasskeys data={data()} />);
    expect(output).toContain("이 주소에서 사용 불가");
    expect(output).not.toContain("백업됨");
    expect(output).toMatch(/data-label="최근 사용">—<\/td>/);
  });
  it("shows the zero as the centred EmptyState also where the address cannot use passkeys", () => {
    const value = data();
    value.passkeys = [];
    value.availability = { available: false, reason: "ip_host" };
    const output = html(<AccountPasskeys data={value} />);
    expect(output).toMatch(/data-align="center"[^>]*><p[^>]*>등록한 패스키가 없습니다\.<\/p>/);
  });
  it("renders empty, OAuth-only, limit and removal-success states", () => {
    const empty = data();
    empty.passkeys = [];
    const emptyOutput = html(<AccountPasskeys data={empty} />);
    expect(emptyOutput).toMatch(/<h1[^>]*>패스키<\/h1><span[^>]*data-tag=""[^>]*>0\/10<\/span>/);
    expect(emptyOutput).toContain("등록한 패스키가 없습니다");
    const oauth = data();
    oauth.hasPassword = false;
    oauth.passkeys = [];
    expect(html(<AccountPasskeys data={oauth} />)).toContain(
      "외부 로그인 전용 계정은 패스키를 등록할 수 없습니다.",
    );
    const limit = data();
    limit.passkeys = Array.from({ length: 10 }, (_, i) => ({
      ...row,
      id: `${i}`,
    }));
    const limitOutput = html(<AccountPasskeys data={limit} />);
    expect(limitOutput).toMatch(/<span[^>]*data-tag=""[^>]*>10\/10<\/span>/);
    expect(limitOutput).toContain("10개를 모두 등록했습니다. 사용하지 않는 패스키를 삭제하세요.");
    expect(limitOutput).not.toContain(
      'href="/account/passkeys/new"',
    );
  });
});
describe("registration and removal", () => {
  it("keeps fields wide and shows unavailable browser and account reasons", () => {
    mocks.supported = false;
    const output = html(<RegisterPasskeyForm data={data()} />);
    expect(output).toContain("이 브라우저에서는 패스키를 등록할 수 없습니다.");
    expect(output).toMatch(/<button[^>]*disabled/);
    expect(output).not.toContain('placeholder="현재 비밀번호 입력"');
  });
  it.each([
    ["waiting", "기기에서 확인하세요."],
    ["cancelled", "패스키 등록을 취소했습니다."],
    ["failed", "패스키를 등록하지 못했습니다. 다시 시도하세요."],
    ["duplicate", "이 기기에는 이미 등록된 패스키가 있습니다"],
  ])("renders %s", (phase, text) => {
    mocks.phase = phase;
    expect(html(<RegisterPasskeyForm data={data()} />)).toContain(text);
  });
  it.each([
    ["cancelled", "패스키 등록을 취소했습니다."],
    ["failed", "패스키를 등록하지 못했습니다. 다시 시도하세요."],
    ["duplicate", "이 기기에는 이미 등록된 패스키가 있습니다"],
  ])("focuses the message after a try that ended as %s", (phase, text) => {
    mocks.phase = phase;
    const output = html(<RegisterPasskeyForm data={data()} />);
    const { state, options } = focus;
    expect([state, options?.failed]).toEqual([phase, true]);
    // The browser would search the form: its only alert or status is the message.
    const found: string[] = [];
    const form = { querySelector: (selector: string) => { found.push(selector); return null; } };
    options!.target!(form as unknown as HTMLFormElement);
    expect(found).toEqual(["[data-form-error-summary]", '[role="alert"],[role="status"]']);
    const messages = output.split(/(?=<[a-z]+[^>]* role="(?:alert|status)")/).slice(1);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain(text);
  });
  it.each(["idle", "waiting"])("leaves the focus alone while %s", (phase) => {
    mocks.phase = phase;
    html(<RegisterPasskeyForm data={data()} />);
    expect(focus.options?.failed).toBe(false);
  });
  it("puts wrong-password details on the field and 429/409 errors in a banner", () => {
    mocks.phase = "failed";
    mocks.result = {
      ok: false,
      error: "입력값이 올바르지 않습니다.",
      fieldErrors: { currentPassword: "현재 비밀번호가 올바르지 않습니다." },
    };
    const wrong = html(<RegisterPasskeyForm data={data()} />);
    expect(wrong).toContain("현재 비밀번호가 올바르지 않습니다.");
    expect(wrong).not.toContain("입력값이 올바르지 않습니다.");
    expect(wrong).not.toContain("패스키를 등록하지 못했습니다.");
    expect(wrong.match(/role="alert"/g)).toHaveLength(1);
    mocks.result.fieldErrors = { currentPassword: "비밀번호 오류", name: "이름 오류" };
    expect(html(<RegisterPasskeyForm data={data()} />)).toMatch(/이름 오류.*비밀번호 오류.*이름 오류/s);
    for (const error of ["너무 많이 시도했습니다.", "다시 시작하세요."]) {
      mocks.result = { ok: false, error };
      expect(html(<RegisterPasskeyForm data={data()} />)).toMatch(
        /role="alert"/,
      );
      expect(html(<RegisterPasskeyForm data={data()} />)).toContain(error);
    }
  });
  it("keeps the gap of the form between the list of errors and the first card (M4-2)", () => {
    mocks.phase = "failed";
    mocks.result = { ok: false, error: "입력값이 올바르지 않습니다.", fieldErrors: { currentPassword: "비밀번호 오류" } };
    const output = html(<RegisterPasskeyForm data={data()} />);
    // The stack gives the gap: the list is its first child and the card follows, as in the rename form.
    const stack = html(<FormStack>{null}</FormStack>).replace("</div>", "");
    const [, inside] = output.split(stack);
    expect(inside).toMatch(/^<div[^>]*role="alert"/);
    expect(inside!.indexOf("data-form-error-summary")).toBeLessThan(inside!.indexOf("data-card"));
  });
  it.each([
    { userId: undefined, id: "key-1", all: false },
    { userId: "u1", id: "key-1", all: false },
    { userId: "u1", id: undefined, all: true },
  ])("preserves delete payload $userId/$id/$all and field errors", (props) => {
    mocks.state = {
      ok: false,
      error: "입력값이 올바르지 않습니다.",
      fieldErrors: { currentPassword: "비밀번호 오류" },
    };
    const output = html(
      <RemovePasskeyDialog
        action={{
          id: props.userId
            ? "admin.users.passkeys.remove"
            : "account.passkeys.remove",
          args: [],
        }}
        {...props}
        name="개인 노트북"
        email="member@example.test"
        onClose={() => {}}
      />,
    );
    expect(output.includes('name="userId"')).toBe(Boolean(props.userId));
    expect(output).not.toMatch(/placeholder="(?:현재|관리자) 비밀번호 입력"/);
    expect(output.includes('name="id"')).toBe(Boolean(props.id));
    expect(output.includes('name="all"')).toBe(props.all);
    expect(output).toContain('name="currentPassword"');
    expect(output).toContain("비밀번호 오류");
    expect(output).not.toContain("입력값이 올바르지 않습니다.");
    expect(output).toContain(
      props.all
        ? "패스키 0개를 모두 삭제하시겠습니까?"
        : props.userId
          ? "개인 노트북 패스키를 삭제하시겠습니까?"
          : "이 패스키를 삭제하시겠습니까?",
    );
    expect(html(<RenamePasskeyForm row={row} />)).toMatch(/max[Ll]ength="64"/);
  });
  it("names a refused passkey name once in the list and once on the field", () => {
    const refusal = "이름을 1~64자로 입력하세요.";
    mocks.state = { ok: false, error: "입력값이 올바르지 않습니다.", fieldErrors: { name: refusal } };
    const output = html(<RenamePasskeyForm row={row} />);
    expect(output.split(refusal)).toHaveLength(3);
    expect(output).not.toContain("입력값이 올바르지 않습니다.");
    expect(output).toMatch(/<input[^>]*name="name"[^>]*aria-invalid="true"|<input[^>]*aria-invalid="true"[^>]*name="name"/);
    expect(output).toMatch(/<input[^>]*value="개인 노트북"/);
  });
  it("keeps the name field of a rename at half the card and a refusal below it", () => {
    mocks.state = { ok: false, error: "이름을 저장하지 못했습니다." };
    const output = html(<RenamePasskeyForm row={row} />);
    expect(output).toContain(`<div class="${formFieldsClassName({ columns: 2 })}">`);
    expect(output).toMatch(/<div[^>]*data-wide=""[^>]*role="alert"/);
  });
  it.each([false, true])(
    "warns about removed passkeys without redundant session copy (all=%s)",
    (all) => {
      const output = html(
        <RemovePasskeyDialog
          action={{ id: "admin.users.passkeys.remove", args: [] }}
          userId="u1"
          email="admin@example.test"
          name={all ? undefined : row.name}
          isSelf
          all={all}
          id={all ? undefined : "key-1"}
          onClose={() => {}}
        />,
      );
      expect(output).toContain(
        all ? "삭제한 패스키는 다시 등록해야 합니다." : `「${row.name}」 패스키로는 더 이상 로그인할 수 없습니다.`,
      );
      expect(output).not.toContain("이 계정의 다른 세션은 모두 로그아웃되고");
      expect(output).not.toContain(
        "사용자의 모든 기기에서 로그인이 종료됩니다.",
      );
    },
  );
  it("keeps the admin passkey section free of the page-owned removal result", () => {
    const output = html(
      <AdminPasskeys
        data={data()}
        userId="u1"
        email="admin@example.test"
        isSelf
      />,
    );
    expect(output).not.toContain("패스키를 삭제했습니다.");
    expect(output).not.toContain(
      "패스키를 삭제하고 사용자의 로그인을 종료했습니다.",
    );
  });
  it("disables admin removal for passwordless actors and keeps its section notice", () => {
    const value = data();
    value.canRemove = false;
    const output = html(
      <AdminPasskeys data={value} userId="u1" email="member@example.test" />,
    );
    expect(output).toContain("외부 로그인 전용 관리자 계정");
    expect(output).not.toContain(
      "패스키를 삭제하고 사용자의 로그인을 종료했습니다.",
    );
    expect(output).toMatch(/<button[^>]*disabled/);
  });
});
it("tells an administrator without a password about removal only when the user has a passkey", () => {
  const section = (passkeys: PasskeyListView["passkeys"]) =>
    html(<AdminPasskeys data={{ ...data(), canRemove: false, passkeys }} userId="u1" email="member@example.test" />);
  expect(section([row])).toContain("외부 로그인 전용 관리자 계정은 패스키를 삭제할 수 없습니다.");
  const empty = section([]);
  expect(empty).toContain("등록된 패스키가 없습니다.");
  expect(empty).not.toContain("외부 로그인 전용 관리자 계정");
  expect(empty).not.toContain("비밀번호를 사용하는 관리자에게 요청하세요.");
});
it("offers 「전체 삭제」 only when the user has a passkey", () => {
  const section = (value: PasskeyListView) =>
    html(<AdminPasskeys data={value} userId="u1" email="member@example.test" />);
  expect(section(data())).toMatch(/<button[^>]*>전체 삭제<\/button>/);
  const empty = section({ ...data(), passkeys: [] });
  expect(empty).toContain("등록된 패스키가 없습니다.");
  expect(empty).not.toContain("<button");
});
describe("login", () => {
  it.each([
    ["idle", "패스키로 로그인"],
    ["waiting", "기기에서 확인하세요"],
    ["cancelled", "로그인을 취소했습니다."],
    ["failed", "패스키를 확인하지 못했습니다. 다시 시도하세요."],
  ])("renders %s without marking password inputs", (phase, text) => {
    mocks.phase = phase;
    const output = html(
      <LoginScreen state="default" providers={[]} passkeyAvailable />,
    );
    expect(output).toContain(text);
    expect(output).not.toContain('aria-invalid="true"');
    expect(output).not.toMatch(/name="password"[^>]*disabled/);
    expect(output).not.toContain('placeholder="비밀번호 입력"');
  });
  it("uses one divider before passkey and providers and hides unavailable passkeys", () => {
    const providers = [{ id: "oidc", name: "회사" }];
    const output = html(
      <LoginScreen state="default" providers={providers} passkeyAvailable />,
    );
    expect(output.match(/>또는</g)).toHaveLength(1);
    expect(output.indexOf("패스키로 로그인")).toBeLessThan(
      output.indexOf("회사 로그인"),
    );
    expect(
      html(
        <LoginScreen state="default" providers={[]} passkeyAvailable={false} />,
      ),
    ).not.toContain("패스키로 로그인");
  });
});

it.each([false, true, undefined])(
  "shows no unavailable note on the public login screen (%s)",
  (available) => {
    const output = html(
      <LoginScreen
        state="default"
        providers={[]}
        passkeyAvailable={available}
      />,
    );
    expect(output).not.toContain("쓸 수 없습니다");
    expect(output.includes("패스키로 로그인")).toBe(available === true);
    expect(output).not.toContain("AUTH_URL");
  },
);

it("prioritizes passwordless, count, then connection blocks without a disabled form", () => {
  const value: PasskeyListView = {
    ...data(),
    hasPassword: false,
    passkeys: Array.from({ length: 10 }, (_, i) => ({ ...row, id: String(i) })),
    availability: { available: false, reason: "insecure_origin" },
  };
  let output = html(<NewPasskeyView data={value} role="admin" />);
  expect(output).toContain(
    "외부 로그인 전용 계정은 패스키를 등록할 수 없습니다.",
  );
  expect(output).not.toContain("<form");
  value.hasPassword = true;
  output = html(<NewPasskeyView data={value} role="admin" />);
  expect(output).toContain("패스키는 10개까지 등록할 수 있습니다. 사용하지 않는 패스키를 삭제하세요.");
  expect(output).not.toContain("<form");
  value.passkeys = [];
  output = html(<NewPasskeyView data={value} role="admin" />);
  expect(output).toContain("패스키 접속 조건 확인 실패");
  expect(output).not.toContain("<form");
  value.availability = { available: true, reason: null };
  expect(html(<NewPasskeyView data={value} />)).toMatch(/<button[^>]*type="submit"[^>]*>.*패스키 등록/);
});
it("shows a scheme-only mismatch and the backup status", () => {
  const output = html(
    <PasskeyDetailView
      data={{
        passkey: {
          ...row,
          origin: "http://localhost:8080",
          createdAt: "2026-11-01T00:00:00Z",
          lastUsedAt: null,
        },
        currentOrigin: "https://localhost:8080",
        availability: { available: true, reason: null },
        hasPassword: true,
        canRemove: true,
      }}
    />,
  );
  expect(output).toContain("이 주소(localhost:8080)에서는 쓸 수 없습니다.");
  expect(output).toContain("백업 상태");
  expect(output).toMatch(/<dt>최근 사용<\/dt><dd[^>]*>—<\/dd>/);
  expect(output).toContain('data-notes=""');
  expect(output).not.toContain("기기를 잃어도");
  const opener = output.match(/<button[^>]*>삭제<\/button>/)?.[0];
  expect(opener).toContain(`class="${buttonClassName({ variant: "dangerOutline" })}"`);
});
it("names the reason and the way out in a fact 「삭제」 when the account cannot remove its passkey", () => {
  const view = (canRemove: boolean) =>
    html(
      <PasskeyDetailView
        data={{
          passkey: { ...row, createdAt: "2026-11-01T00:00:00Z", lastUsedAt: null, unavailableHere: false },
          currentOrigin: "https://admin.example.test",
          availability: { available: true, reason: null },
          hasPassword: canRemove,
          canRemove,
        }}
        query={{ renamed: "1" }}
      />,
    );
  const kept = view(false);
  expect(kept).toMatch(
    /<div[^>]*data-wide=""[^>]*><dt>삭제<\/dt><dd[^>]*>외부 로그인 전용 계정은 패스키를 삭제할 수 없습니다\. 비밀번호를 사용하는 관리자에게 요청하세요\.<\/dd>/,
  );
  expect(kept).not.toMatch(/<button[^>]*>삭제<\/button>/);
  // The place of results holds the result alone.
  expect(kept.match(/role="status"/g)).toHaveLength(1);
  expect(kept).toContain("이름을 변경했습니다.");
  expect(view(true)).not.toContain("<dt>삭제</dt>");
});
it("leaves the note of the fact 「삭제」 empty beside the note of another address", () => {
  const output = html(
    <PasskeyDetailView
      data={{
        passkey: { ...row, createdAt: "2026-11-01T00:00:00Z", lastUsedAt: null },
        currentOrigin: "https://admin.example.test",
        availability: { available: true, reason: null },
        hasPassword: false,
        canRemove: false,
      }}
    />,
  );
  expect(output).toContain('data-notes=""');
  expect(output).toContain("이 주소(admin.example.test)에서는 쓸 수 없습니다.");
  // data.module.css gives the value of a wide fact the column of its note only when that note is `:empty`.
  expect(output).toMatch(
    /<div[^>]*data-wide=""[^>]*><dt>삭제<\/dt><dd[^>]*>외부 로그인 전용 계정은 [^<]*요청하세요\.<\/dd><dd[^>]*><\/dd><\/div>/,
  );
});
it("uses the short passkey note when the current origin is unavailable", () => {
  const output = html(
    <PasskeyDetailView
      data={{
        passkey: { ...row, createdAt: "2026-11-01T00:00:00Z", lastUsedAt: null },
        currentOrigin: null,
        availability: { available: false, reason: "insecure_origin" },
        hasPassword: true,
        canRemove: true,
      }}
    />,
  );
  expect(output).toContain("이 접속에서는 쓸 수 없습니다.</");
});
it("keeps an admin table name plain and retains the action column", () => {
  const output = html(
    <AdminPasskeys data={data()} userId="u1" email="member@example.test" />,
  );
  expect(output).toContain("작업");
  expect(output).toContain('data-label="작업"');
  expect(output).not.toContain('href="/account/passkeys/key-1"');
});
it("keeps a linked-provider refusal in the row message", () => {
  mocks.state = { ok: false, error: "마지막 로그인 방법입니다." };
  const output = html(
    <LinkedLogins
      hasPassword
      rows={[
        {
          providerId: "company",
          name: "회사",
          linkedAt: new Date("2026-11-01T00:00:00Z"),
        },
      ]}
    />,
  );
  expect(output).toMatch(
    /<li[^>]*>[\s\S]*<form[\s\S]*<\/form>[\s\S]*마지막 로그인 방법입니다\.[\s\S]*<\/li>/,
  );
});

it("server-renders stable connection facts and skeletons before browser diagnostics", () => {
  const value = data();
  value.availability = { available: false, reason: "insecure_origin" };
  const output = html(<AccountPasskeys data={value} role="admin" />);
  expect(output).toContain('aria-busy="true"');
  expect(output).toContain("서버가 이 접속을 HTTPS로 확인하지 못했습니다.");
  expect(output).toContain("확인하는 중");
  expect(output).not.toContain("AUTH_URL");
  expect(output).not.toContain("CDN");
});

it("keeps the browser-address label while IP diagnostics are pending", () => {
  const value = data();
  value.availability = { available: false, reason: "ip_host" };
  const output = html(<AccountPasskeys data={value} role="admin" />);
  expect(output).toContain("브라우저 주소");
  expect(output).not.toContain("브라우저 연결");
  expect(output).toMatch(/<span[^>]*>확인하는 중<\/span>/);
});
