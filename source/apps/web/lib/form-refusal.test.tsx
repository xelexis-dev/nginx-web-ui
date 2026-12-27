import { isValidElement, type ChangeEvent, type ComponentProps, type SubmitEvent, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

type Answer = Pick<NodeActionState, "ok" | "error" | "fieldErrors" | "nodeError" | "timedOut">;
type Control = { value: string; validity: { typeMismatch: boolean; badInput: boolean } };

// The form under test keeps its own hooks here between two looks, as it does in the browser. The controls inside
// it are drawn by the real React.
const hooks = vi.hoisted(() => ({
  own: false,
  at: 0,
  slots: [] as unknown[],
  action: undefined as unknown,
  answerAt: -1,
  submit: vi.fn(),
}));
vi.mock("react", async (original) => {
  const react = await original<typeof import("react")>();
  const slot = (first: () => unknown) => {
    const at = hooks.at++;
    if (!(at in hooks.slots)) hooks.slots[at] = first();
    return at;
  };
  return {
    ...react,
    useState: (initial: unknown) => {
      if (!hooks.own) return react.useState(initial);
      const at = slot(() => initial);
      return [hooks.slots[at], (next: unknown) => {
        hooks.slots[at] = typeof next === "function" ? next(hooks.slots[at]) : next;
      }];
    },
    useRef: (initial: unknown) => hooks.own ? hooks.slots[slot(() => ({ current: initial }))] : react.useRef(initial),
    useCallback: (callback: () => void, deps: unknown[]) =>
      hooks.own ? hooks.slots[slot(() => callback)] : react.useCallback(callback, deps),
    useEffect: (effect: () => void, deps?: unknown[]) => hooks.own ? undefined : react.useEffect(effect, deps),
    useActionState: (action: unknown, initial: unknown) => {
      hooks.action = action;
      hooks.answerAt = slot(() => initial);
      return [hooks.slots[hooks.answerAt], () => undefined, false];
    },
  };
});
vi.mock("@/lib/use-api-action", () => ({ useApiAction: () => hooks.submit }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));

import { ProviderForm } from "@/app/admin/oauth/provider-form";
import { TwoFactorEnroll } from "@/app/(app)/account/2fa/two-factor-forms";
import { TokenForm } from "@/app/(app)/account/tokens/token-form";
import { NodeForm } from "@/app/(app)/nodes/node-form";
import { EditUserForms } from "@/app/admin/users/[id]/edit/edit-user-forms";
import { UserForm } from "@/app/admin/users/user-form";
import { SetupForm } from "@/app/setup/setup-form";
import { CertificateEditForm } from "@/components/certificates/certificate-edit-form";
import { CertificateForm } from "@/components/certificates/certificate-form";
import type { NodeActionState } from "@/lib/node-action-state";

afterEach(() => hooks.submit.mockReset());

/** One form on the screen: `fields` stand for what the browser holds, `press` for its submit button. */
function mount(view: () => ReactNode, fields: Record<string, Partial<Control["validity"]> & { value?: string }>) {
  hooks.slots = [];
  const controls: Record<string, Control> = Object.fromEntries(
    Object.entries(fields).map(([name, { value = "", typeMismatch = false, badInput = false }]) =>
      [name, { value, validity: { typeMismatch, badInput } }]),
  );
  const look = () => {
    hooks.at = 0;
    hooks.own = true;
    try {
      return view() as ReactElement<ComponentProps<"form">>;
    } finally {
      hooks.own = false;
    }
  };
  // The form need not be the outermost element: the provider's has the question of its stop beside it (nwui-108, page M11 point 2).
  const drawnForm = () =>
    find(look(), (props) => typeof props.onSubmit === "function") as unknown as ComponentProps<"form">;
  // The token field stands on the page only with its way. `controls.dnsToken` gives it a value that no handler heard of.
  const tokenField = () => {
    const drawn = tokenIn(renderToStaticMarkup(look()));
    return drawn === undefined ? null : { value: controls.dnsToken?.value ?? drawn };
  };
  const form = {
    onreset: null,
    ownerDocument: { activeElement: null },
    elements: { namedItem: (name: string) => (name === "dnsToken" ? tokenField() : controls[name] ?? null) },
    querySelector: (selector: string) => controls[/^input\[name="(\w+)"\]$/.exec(selector)?.[1] ?? ""] ?? null,
  } as unknown as HTMLFormElement;
  const { ref } = drawnForm();
  const unmount = typeof ref === "function" ? ref(form) : undefined;
  return {
    unmount: () => { if (typeof unmount === "function") unmount(); },
    controls,
    use: (match: (props: Props) => boolean) => find(look(), match)!,
    html: () => renderToStaticMarkup(look()),
    /** Whether the submit went on to the API, which then gives `answer`; a command that moved on gives none. */
    async press(answer: Answer | Error | "moved on" = { ok: false }) {
      let stopped = false;
      drawnForm().onSubmit!({
        currentTarget: form,
        get defaultPrevented() { return stopped; },
        preventDefault: () => { stopped = true; },
      } as unknown as SubmitEvent<HTMLFormElement>);
      if (stopped) return false;
      look();
      hooks.submit.mockImplementationOnce(async (previous: Answer) => {
        if (answer instanceof Error) throw answer;
        // A real answer is parsed anew each time; the state that went in comes back only from a command that moved on.
        return answer === "moved on" ? previous : { ...answer };
      });
      const { action, answerAt } = hooks;
      const data = new FormData();
      const token = tokenField();
      if (token) data.set("dnsToken", token.value);
      hooks.slots[answerAt] = await (action as (previous: unknown, form: FormData) => Promise<Answer>)(
        hooks.slots[answerAt], data,
      );
      // React resets the form with the answer, and the browser then empties what no handler keeps.
      const reset = new Event("reset", { cancelable: true });
      form.onreset?.call(form, reset);
      if (!reset.defaultPrevented) for (const control of Object.values(controls)) control.value = "";
      return true;
    },
  };
}

/** The message that stands below a field. */
function fieldError(html: string, id: string) {
  return new RegExp(`<p[^>]* id="${id}-error"[^>]*>(.*?)</p>`).exec(html)?.[1]?.replace(/<svg.*?<\/svg>|<[^>]*>/g, "");
}

/** What stands in the token field of a certificate form, the only place on the page that may hold it. */
function tokenIn(html: string) {
  const fields = html.match(/<input[^>]*name="dnsToken"[^>]*>/g) ?? [];
  expect(fields.length).toBeLessThan(2);
  return fields[0] && (/ value="([^"]*)"/.exec(fields[0])?.[1] ?? "");
}

/** The messages of the list above the form, in their order. */
function listed(html: string) {
  const list = /data-form-error-summary[^>]*>(.*?)<\/span>/.exec(html)?.[1] ?? "";
  return [...list.matchAll(/>([^<]+)<\/button>/g)].map(([, text]) => text);
}

type Props = Record<string, unknown> & { children?: ReactNode };

/** The control inside the drawn form whose props `match`, to be used as a person would. */
function find(node: ReactNode, match: (props: Props) => boolean): Props | undefined {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = find(child, match);
      if (found) return found;
    }
  }
  if (!isValidElement<Props>(node)) return undefined;
  return match(node.props) ? node.props : find(node.props.children, match);
}

/** What a certificate form says at its token when a press without one was not sent. */
const again = "이번에는 보내지 않았습니다. 토큰을 다시 입력하세요.";

const newCertificate = () => CertificateForm({
  action: { id: "certificates.createCertificate", args: [] }, defaultEmail: "", cancelHref: "/certificates",
});
const editCertificate = () => CertificateEditForm({
  action: { id: "certificates.updateCertificate", args: [] }, id: "c1", cancelHref: "/certificates/c1", hasStoredToken: true,
  defaults: { alias: "", domains: ["a.example.test"], email: "ops@example.test", staging: false, challengeType: "dns-01", dnsProvider: "cloudflare" },
});

describe("an email that the browser refuses (P6-1)", () => {
  const forms = [
    ["first administrator", SetupForm, "email", "올바른 이메일 형식을 입력하세요."],
    ["new user", UserForm, "user-email", "올바른 이메일 형식을 입력하세요."],
    ["new certificate", newCertificate, "cert-email", "올바른 이메일을 입력하세요."],
    ["certificate", editCertificate, "cert-email", "올바른 이메일을 입력하세요."],
  ] as const;

  it.each(forms)("%s: is told at its field and not sent; the corrected one is sent", async (_name, view, id, message) => {
    const form = mount(view, { email: { value: "admin@example.com,", typeMismatch: true } });
    expect(await form.press()).toBe(false);
    expect(hooks.submit).not.toHaveBeenCalled();
    expect(fieldError(form.html(), id)).toBe(message);

    form.controls.email = { value: "admin@example.com", validity: { typeMismatch: false, badInput: false } };
    expect(await form.press()).toBe(true);
    expect(hooks.submit).toHaveBeenCalledOnce();
    expect(form.html()).not.toContain(message);
  });

  it.each(forms)("%s: a blank one is left to the API, which names it with the other blanks", async (_name, view, id) => {
    const form = mount(view, { email: { value: "" } });
    expect(await form.press({ ok: false, error: "입력값이 올바르지 않습니다.", fieldErrors: { email: "API의 말" } })).toBe(true);
    expect(fieldError(form.html(), id)).toBe("API의 말");
  });

  it("new user: is told together with an unequal confirmation, in the order of the screen", async () => {
    const form = mount(UserForm, {
      email: { value: "admin@example.com,", typeMismatch: true }, password: { value: "fixture-1" }, confirmPassword: { value: "fixture-2" },
    });
    expect(await form.press()).toBe(false);
    expect(listed(form.html())).toEqual(["올바른 이메일 형식을 입력하세요.", "비밀번호가 일치하지 않습니다."]);
  });
});

describe("a submit that the browser stops after the API refused the one before (X1-2)", () => {
  const refused = {
    ok: false, error: "입력값이 올바르지 않습니다.",
    fieldErrors: { email: "올바른 이메일 형식을 입력하세요.", password: "비밀번호는 최소 8자 이상이어야 합니다." },
  };

  it.each([["first administrator", SetupForm, "password"], ["new user", UserForm, "user-password"]] as const)(
    "%s: names only what is wrong now, and the API names the rest again", async (_name, view, passwordId) => {
      const form = mount(view, { email: { value: "" }, password: { value: "short" }, confirmPassword: { value: "short" } });
      await form.press(refused);
      expect(fieldError(form.html(), passwordId)).toBe("비밀번호는 최소 8자 이상이어야 합니다.");

      form.controls.password!.value = form.controls.confirmPassword!.value = "long-enough";
      form.controls.email = { value: "a@example.com,", validity: { typeMismatch: true, badInput: false } };
      expect(await form.press()).toBe(false);
      expect(form.html()).toContain("올바른 이메일 형식을 입력하세요.");
      expect(form.html()).not.toContain("비밀번호는 최소 8자 이상이어야 합니다.");

      form.controls.email = { value: "a@example.com", validity: { typeMismatch: false, badInput: false } };
      expect(await form.press(refused)).toBe(true);
      expect(fieldError(form.html(), passwordId)).toBe("비밀번호는 최소 8자 이상이어야 합니다.");
    },
  );

  it("certificate: after a refused token an empty field is asked for together with a wrong email", async () => {
    const form = mount(editCertificate, { email: { value: "ops@example.test" } });
    const type = (value: string) => {
      const field = form.use((props) => props.htmlFor === "cert-dns-token").children as ReactElement<ComponentProps<"input">>;
      field.props.onChange!({ target: { value } } as unknown as ChangeEvent<HTMLInputElement>);
    };
    const choose = (value: string) => (form.use((props) => props.label === "검증 방식").onChange as (value: string) => void)(value);
    type("refused-token");
    await form.press({ ok: false, error: "토큰 오류", fieldErrors: { dnsToken: "토큰 오류" } });

    form.controls.email = { value: "ops@example.test,", validity: { typeMismatch: true, badInput: false } };
    expect(await form.press()).toBe(false);
    expect(fieldError(form.html(), "cert-email")).toBe("올바른 이메일을 입력하세요.");
    // The stop has its own words for the token, and the refusal remembered from before does not cover them.
    expect(fieldError(form.html(), "cert-dns-token")).toBe(again);
    expect(form.html()).not.toContain("토큰 오류");

    // Without the token's field nothing of it is sent.
    choose("http-01");
    expect(form.html()).not.toContain(again);
    expect(form.html()).not.toContain("토큰 오류");
    expect(fieldError(form.html(), "cert-email")).toBe("올바른 이메일을 입력하세요.");
    choose("dns-01");
    type("another-token");
    expect(await form.press()).toBe(false);
    expect(fieldError(form.html(), "cert-dns-token")).toBeUndefined();
    expect(fieldError(form.html(), "cert-email")).toBe("올바른 이메일을 입력하세요.");
  });

  describe("certificate: a refused token and the answers after it", () => {
    const token = { ok: false, error: "토큰 오류", fieldErrors: { dnsToken: "토큰 오류" } };
    const domains = { ok: false, error: "입력값이 올바르지 않습니다.", fieldErrors: { domains: "도메인 오류" } };

    async function refusedToken() {
      const form = mount(editCertificate, { email: { value: "ops@example.test" } });
      const type = (value: string) => {
        const field = form.use((props) => props.htmlFor === "cert-dns-token").children as ReactElement<ComponentProps<"input">>;
        field.props.onChange!({ target: { value } } as unknown as ChangeEvent<HTMLInputElement>);
      };
      type("refused-token");
      await form.press(token);
      expect(tokenIn(form.html())).toBe("");
      expect(fieldError(form.html(), "cert-dns-token")).toBe("토큰 오류");
      return { form, type };
    }

    it.each<[string, Answer, string]>([
      ["names no field", { ok: false, error: "발급이 진행 중입니다. 완료되거나 중단한 뒤 수정하세요." }, "발급이 진행 중입니다."],
      ["is a node that cannot be reached", {
        ok: false,
        nodeError: {
          failure: { kind: "unreachable", message: "노드에 연결할 수 없습니다." },
          nodeId: "n1", retryHref: "/nodes/n1/certificates/c1/edit", listHref: "/nodes/n1/certificates",
        },
      }, "노드의 인증서 설정이 이미 바뀌었을 수 있습니다."],
    ])("comes back after a detour over HTTP-01 whose answer %s, which is still shown", async (_case, answer, text) => {
      const { form } = await refusedToken();
      const choose = (value: string) => (form.use((props) => props.label === "검증 방식").onChange as (value: string) => void)(value);
      choose("http-01");
      expect(await form.press(answer)).toBe(true);
      choose("dns-01");
      expect(fieldError(form.html(), "cert-dns-token")).toBe("토큰 오류");
      expect(form.html()).toContain(text);
    });

    it("gives way to a new token, and comes back when that one is deleted by hand", async () => {
      const { form, type } = await refusedToken();
      type("another-token");
      await form.press(domains);
      expect(tokenIn(form.html())).toBe("another-token");
      expect(form.html()).not.toContain("토큰 오류");
      type("");
      expect(tokenIn(form.html())).toBe("");
      expect(fieldError(form.html(), "cert-dns-token")).toBe("토큰 오류");
    });

    it.each([
      ["HTTP-01", "검증 방식", "http-01", "dns-01"],
      ["「직접 입력」", "TXT 자동 등록", "", "cloudflare"],
    ] as const)("comes back after a detour over %s with another refusal in between", async (_way, label, detour, back) => {
      const { form } = await refusedToken();
      const choose = (value: string) => (form.use((props) => props.label === label).onChange as (value: string) => void)(value);
      choose(detour);
      expect(form.html()).not.toContain('id="cert-dns-token"');
      // The token was not judged again, and the answer about it is gone.
      await form.press(domains);
      expect(form.html()).not.toContain("토큰 오류");
      expect(fieldError(form.html(), "cert-domains")).toBe("도메인 오류");

      choose(back);
      expect(tokenIn(form.html())).toBe("");
      expect(fieldError(form.html(), "cert-dns-token")).toBe("토큰 오류");
      expect(fieldError(form.html(), "cert-domains")).toBe("도메인 오류");
      expect(form.html()).toMatch(/<a[^>]*href="#cert-dns-token"[^>]*>토큰 오류<\/a>/);
    });

    // The save empties the field too; the form is still drawn until the next page is there.
    it.each<[string, Answer | "moved on"]>([["moves on", "moved on"], ["answers", { ok: true }]])(
      "is forgotten with a save that %s", async (_case, saved) => {
        const { form, type } = await refusedToken();
        type("another-token");
        await form.press(domains);
        await form.press(saved);
        expect(tokenIn(form.html())).toBe("");
        expect(form.html()).not.toContain("토큰 오류");
      },
    );
  });

  it("password reset: an unequal confirmation stands alone as well", async () => {
    // The second form of the page; its two fields are read through their refs.
    const form = mount(() => {
      const page = EditUserForms({ id: "u1", currentRole: "editor", hasPassword: true }) as ReactElement<{ children: ReactNode[] }>;
      return page.props.children.at(-1);
    }, {});
    const type = (name: string, value: string) => {
      (form.use((props) => props.name === name).ref as { current: unknown }).current = { value };
    };
    type("password", "short");
    type("confirmPassword", "short");
    await form.press({ ok: false, error: "입력값이 올바르지 않습니다.", fieldErrors: { password: "비밀번호는 최소 8자 이상이어야 합니다." } });
    expect(listed(form.html())).toEqual(["비밀번호는 최소 8자 이상이어야 합니다."]);

    type("password", "long-enough");
    expect(await form.press()).toBe(false);
    expect(listed(form.html())).toEqual(["비밀번호가 일치하지 않습니다."]);
    expect(fieldError(form.html(), "edit-user-password")).toBeUndefined();
    expect(fieldError(form.html(), "edit-user-password-confirm")).toBe("비밀번호가 일치하지 않습니다.");
  });
});

describe("a Cloudflare token typed into a form that is refused (P6-2)", () => {
  const forms = [
    ["new certificate", newCertificate, ""],
    ["certificate", editCertificate, ""],
  ] as const;

  function typed(view: () => ReactNode) {
    const form = mount(view, { email: { value: "ops@example.test" } });
    const choose = (label: string, value: string) =>
      (form.use((props) => props.label === label).onChange as (value: string) => void)(value);
    choose("검증 방식", "dns-01");
    choose("TXT 자동 등록", "cloudflare");
    const field = form.use((props) => props.htmlFor === "cert-dns-token").children as ReactElement<ComponentProps<"input">>;
    field.props.onChange!({ target: { value: "new-token" } } as unknown as ChangeEvent<HTMLInputElement>);
    expect(tokenIn(form.html())).toBe("new-token");
    return form;
  }

  it.each(forms)("%s: stays when only other fields are named", async (_name, view) => {
    const form = typed(view);
    const refusal = { ok: false, error: "입력값이 올바르지 않습니다.", fieldErrors: { domains: "도메인을 1개 이상 입력하세요. (줄당 1개)" } };
    await form.press(refusal);
    expect(tokenIn(form.html())).toBe("new-token");
    // The next try saves it: the form moves on, and the token is gone from the page.
    await form.press("moved on");
    expect(tokenIn(form.html())).not.toBe("new-token");
  });

  const zone: Answer = { ok: false, error: "Cloudflare 토큰 확인 실패 — a.example.test에 해당하는 Cloudflare zone을 찾지 못했습니다." };
  const lost: Answer = { ok: false, error: "API 서버에 요청을 전달하지 못했습니다. 잠시 후 다시 시도하세요." };
  const unreachable: Answer = {
    ok: false,
    nodeError: {
      failure: { kind: "unreachable", message: "노드에 연결할 수 없습니다." },
      nodeId: "n1", retryHref: "/nodes/n1/certificates/c1/edit", listHref: "/nodes/n1/certificates",
    },
  };

  it.each([
    ...forms.flatMap(([name, view, empty]) => [
      [name, "the token itself is refused", view, empty, { ok: false, error: "토큰 오류", fieldErrors: { dnsToken: "토큰 오류", domains: "도메인 오류" } }],
      [name, "it succeeded", view, empty, { ok: true }],
    ] as const),
    ["new certificate", "no field is named", newCertificate, "", zone],
    ["new certificate", "the answer was lost", newCertificate, "", lost],
  ] as const)("%s: is emptied when %s", async (_name, _case, view, empty, answer) => {
    const form = typed(view);
    await form.press(answer);
    expect(tokenIn(form.html())).toBe(empty);
  });

  // An emptied field would send 「__keep__」 with the next press: the old token stays, and the page says it was saved.
  it.each([
    ["Cloudflare refused without naming a field", zone],
    ["the answer was lost", lost],
    ["the node could not be reached", unreachable],
  ])("certificate: is sent again with the next press when %s", async (_case, answer) => {
    const form = typed(editCertificate);
    await form.press(answer);
    expect(tokenIn(form.html())).toBe("new-token");
    await form.press("moved on");
    expect(tokenIn(form.html())).toBe("");
  });

  const named: Answer = { ok: false, error: "토큰 오류", fieldErrors: { dnsToken: "토큰 오류" } };
  const elsewhere: Answer = { ok: false, error: "입력값이 올바르지 않습니다.", fieldErrors: { domains: "도메인 오류" } };
  const card = "노드에 인증서가 이미 만들어졌을 수 있습니다.|노드의 인증서 설정이 이미 바뀌었을 수 있습니다.";
  const type = (form: ReturnType<typeof mount>, value: string) => {
    const field = form.use((props) => props.htmlFor === "cert-dns-token").children as ReactElement<ComponentProps<"input">>;
    field.props.onChange!({ target: { value } } as unknown as ChangeEvent<HTMLInputElement>);
  };
  const way = (form: ReturnType<typeof mount>, value: string) =>
    (form.use((props) => props.label === "검증 방식").onChange as (value: string) => void)(value);

  describe.each(forms)("%s: a press without the token, after one was sent and not saved", (_name, view) => {
    it.each([
      ["the token itself was refused", named],
      ["another field was refused", elsewhere],
      ["no field was named", zone],
      ["the answer was lost", lost],
      ["the node could not be reached", unreachable],
    ])("is not sent when %s", async (_case, answer) => {
      const form = typed(view);
      await form.press(answer);
      type(form, "");
      for (let press = 0; press < 2; press++) {
        expect(await form.press()).toBe(false);
        const html = form.html();
        expect(fieldError(html, "cert-dns-token")).toBe(again);
        expect(html).toMatch(new RegExp(`<a[^>]*href="#cert-dns-token"[^>]*>${again}</a>`));
        expect(html).toContain("입력값이 올바르지 않습니다.");
        expect(html.match(/오류 \d+/g)).toEqual(["오류 1"]);
        expect(html).not.toContain("입력한 토큰을 지웠습니다.");
      }
      expect(hooks.submit).toHaveBeenCalledTimes(1);

      type(form, "another-token");
      expect(await form.press("moved on")).toBe(true);
      expect(token()).toBe("another-token");
      expect(form.html()).not.toContain(again);
    });

    it("keeps the node's card above its own list, which takes the focus", async () => {
      const form = typed(view);
      await form.press(unreachable);
      type(form, "");
      expect(form.html()).toMatch(new RegExp(card));
      expect(form.html()).not.toContain("data-form-error-summary");
      await form.press();
      const html = form.html();
      expect(html.search(new RegExp(card))).toBeGreaterThan(-1);
      expect(html.indexOf("data-form-error-summary")).toBeGreaterThan(html.search(new RegExp(card)));
      // The next answer replaces both.
      type(form, "another-token");
      await form.press(elsewhere);
      expect(form.html()).not.toMatch(new RegExp(card));
    });

    it("is sent when another way is chosen, and the request for the token goes away with its field", async () => {
      const form = typed(view);
      await form.press(lost);
      type(form, "");
      await form.press();
      way(form, "http-01");
      expect(form.html()).not.toContain(again);
      expect(form.html()).not.toMatch(/오류 \d+/);
      expect(await form.press(elsewhere)).toBe(true);
      // That answer proved no save either.
      way(form, "dns-01");
      expect(await form.press()).toBe(false);
    });
  });

  it("certificate: an empty field keeps the stored token again after a save, and until a token was sent", async () => {
    const stored = "저장된 토큰이 있습니다. 바꿀 때만 입력하세요.";
    const form = typed(editCertificate);
    type(form, "");
    expect(form.html()).toContain(stored);
    expect(await form.press(elsewhere)).toBe(true);
    expect(token()).toBe("__keep__");
    expect(form.html()).toContain(stored);

    type(form, "new-token");
    await form.press(elsewhere);
    expect(form.html()).not.toContain(stored);
    expect(form.html()).toContain("필요한 권한: Zone:DNS:Edit, Zone:Zone:Read");
    await form.press({ ok: true });
    expect(form.html()).toContain(stored);
    expect(await form.press()).toBe(true);
    expect(token()).toBe("__keep__");
  });

  it.each(forms.flatMap(([name, view]) => ["   ", "__keep__", " __keep__ "].map((value) => [name, value, view] as const)))(
    "%s: %j is no token and is not sent", async (_name, value, view) => {
      const form = typed(view);
      type(form, value);
      expect(await form.press()).toBe(false);
      expect(hooks.submit).not.toHaveBeenCalled();
      const html = form.html();
      expect(fieldError(html, "cert-dns-token")).toBe("올바른 토큰을 입력하세요.");
      expect(html).toMatch(/<a[^>]*href="#cert-dns-token"[^>]*>올바른 토큰을 입력하세요.<\/a>/);
      expect(html.match(/오류 \d+/g)).toEqual(["오류 1"]);
      // What was typed stays to be corrected; another way needs no token.
      expect(tokenIn(html)).toBe(value);
      way(form, "http-01");
      expect(form.html()).not.toContain("올바른 토큰을 입력하세요.");
      expect(await form.press()).toBe(true);
    },
  );

  const emptied = "입력한 토큰을 지웠습니다. 다시 입력하세요.";

  it.each([["no field is named", zone], ["the answer was lost", lost], ["the node could not be reached", unreachable]])(
    "new certificate: says that it emptied the token when %s", async (_case, answer) => {
      const form = typed(newCertificate);
      expect(form.html()).not.toContain(emptied);
      await form.press(answer);
      expect(form.html()).toContain(emptied);
      type(form, "another-token");
      expect(form.html()).not.toContain(emptied);
    },
  );

  it("new certificate: has one sentence at the token, the field's error or the line", async () => {
    const form = typed(newCertificate);
    await form.press(named);
    expect(form.html()).not.toContain(emptied);
    const kept = typed(newCertificate);
    await kept.press(elsewhere);
    expect(kept.html()).not.toContain(emptied);
    type(kept, "");
    expect(kept.html()).not.toContain(emptied);
  });

  it.each([["the answer was lost", lost], ["the node could not be reached", unreachable]])(
    "certificate: has no such line when %s, as the token stays", async (_case, answer) => {
      const form = typed(editCertificate);
      await form.press(answer);
      expect(tokenIn(form.html())).toBe("new-token");
      expect(form.html()).not.toContain(emptied);
    },
  );

  const token = () => (hooks.submit.mock.lastCall![1] as FormData).get("dnsToken");

  it("certificate: a blank field asks to keep the stored token, a typed one is sent as it is", async () => {
    const form = mount(editCertificate, { email: { value: "ops@example.test" } });
    await form.press();
    expect(token()).toBe("__keep__");
    const other = typed(editCertificate);
    await other.press();
    expect(token()).toBe("new-token");
  });

  it.each(forms)("%s: is gone from the page as soon as another way is chosen", (_name, view) => {
    const form = typed(view);
    const choose = (label: string, value: string) =>
      (form.use((props) => props.label === label).onChange as (value: string) => void)(value);
    // The way that is chosen already changes nothing.
    choose("검증 방식", "dns-01");
    choose("TXT 자동 등록", "cloudflare");
    expect(tokenIn(form.html())).toBe("new-token");
    choose("TXT 자동 등록", "");
    expect(form.html()).not.toContain("new-token");
    choose("TXT 자동 등록", "cloudflare");
    expect(tokenIn(form.html())).toBe("");
  });

  describe.each([
    ["HTTP-01", "검증 방식", "http-01", "dns-01"],
    ["「직접 입력」", "TXT 자동 등록", "", "cloudflare"],
  ])("after a change to %s and back, before anything was sent", (_way, label, other, back) => {
    const stored = "저장된 토큰이 있습니다. 바꿀 때만 입력하세요.";
    const choose = (form: ReturnType<typeof mount>, value: string) =>
      (form.use((props) => props.label === label).onChange as (value: string) => void)(value);

    it("certificate: a typed token is asked for again, and the stored one is not kept in its place", async () => {
      const form = typed(editCertificate);
      choose(form, other);
      choose(form, back);
      expect(form.html()).not.toContain(stored);
      expect(await form.press()).toBe(false);
      expect(hooks.submit).not.toHaveBeenCalled();
      expect(fieldError(form.html(), "cert-dns-token")).toBe(again);
      type(form, "another-token");
      expect(await form.press("moved on")).toBe(true);
      expect(token()).toBe("another-token");
    });

    it("certificate: a refusal over the other way does not forget that", async () => {
      const form = typed(editCertificate);
      choose(form, other);
      expect(await form.press(elsewhere)).toBe(true);
      choose(form, back);
      expect(await form.press()).toBe(false);
      expect(fieldError(form.html(), "cert-dns-token")).toBe(again);
    });

    it("certificate: the stored token is kept when none was typed", async () => {
      const form = mount(editCertificate, {});
      choose(form, other);
      choose(form, back);
      expect(form.html()).toContain(stored);
      expect(await form.press()).toBe(true);
      expect(token()).toBe("__keep__");
    });

    it("new certificate: an empty field is the API's to name", async () => {
      const form = typed(newCertificate);
      choose(form, other);
      choose(form, back);
      expect(await form.press()).toBe(true);
      expect(token()).toBe("");
    });
  });

  it("certificate: a blank field does not ask to keep a token that nobody said is stored", async () => {
    const form = mount(() => CertificateEditForm({
      action: { id: "certificates.updateCertificate", args: [] }, id: "c1", cancelHref: "/certificates/c1", hasStoredToken: undefined,
      defaults: { alias: "", domains: ["a.example.test"], email: "ops@example.test", staging: false, challengeType: "dns-01", dnsProvider: "cloudflare" },
    }), {});
    expect(await form.press()).toBe(true);
    expect(token()).toBe("");
  });

  // Typed before the page was live, or filled in by a tool: the request takes it, so the check looks at the same value.
  describe.each(forms)("%s: a value in the field that no handler heard of", (_name, view) => {
    const fill = (form: ReturnType<typeof mount>, value: string) => {
      form.controls.dnsToken = { value, validity: { typeMismatch: false, badInput: false } };
    };

    it.each(["   ", "__keep__"])("%j is not sent", async (value) => {
      const form = typed(view);
      type(form, "");
      fill(form, value);
      expect(await form.press()).toBe(false);
      expect(fieldError(form.html(), "cert-dns-token")).toBe("올바른 토큰을 입력하세요.");
    });

    it("a token is sent, also after one was refused", async () => {
      const form = typed(view);
      await form.press(named);
      fill(form, "filled-token");
      expect(await form.press("moved on")).toBe(true);
      expect(token()).toBe("filled-token");
    });
  });

  it.each(forms)("%s: is emptied when the request breaks off", async (_name, view, empty) => {
    const form = typed(view);
    await expect(form.press(new Error("broken off"))).rejects.toThrow("broken off");
    expect(tokenIn(form.html())).toBe(empty);
  });
});

describe("a certificate that is saved while the next screen is still to open (M1-10)", () => {
  const forms = [["new certificate", newCertificate], ["certificate", editCertificate]] as const;
  const mounted = (view: () => ReactNode) => mount(view, { email: { value: "ops@example.test" } });
  const locked = (form: ReturnType<typeof mount>) => form.use((props) => props.type === "submit").pending;

  it.each(forms.flatMap(([name, view]) => [
    [name, "moves on", view, "moved on"],
    [name, "answers", view, { ok: true }],
  ] as [string, string, () => ReactNode, Answer | "moved on"][]))(
    "%s: keeps its button locked after a save that %s", async (_name, _case, view, saved) => {
      const form = mounted(view);
      expect(locked(form)).toBe(false);
      await form.press(saved);
      expect(locked(form)).toBe(true);
      expect(form.html()).toMatch(/<button[^>]*type="submit"[^>]*disabled=""/);
    },
  );

  it.each(forms)("%s: is open again after any answer that is no save", async (_name, view) => {
    const form = mounted(view);
    for (const answer of [
      { ok: false, error: "도메인 오류", fieldErrors: { domains: "도메인 오류" } },
      { ok: false, error: "정해진 시간 안에 응답이 없습니다.", timedOut: true },
    ]) {
      await form.press(answer);
      expect(locked(form)).toBe(false);
    }
    await expect(form.press(new Error("network"))).rejects.toThrow("network");
    expect(locked(form)).toBe(false);
  });
});

// No node answers a save of a certificate this way today. If one does, nginx had no part in it (M1-12).
it.each<[string, () => ReactNode]>([
  ["new certificate", newCertificate], ["certificate", editCertificate],
])("%s: a node's refusal of the save is not called a failed nginx -t", async (_name, view) => {
  const message = "인증서를 저장하지 못했습니다.";
  const form = mount(view, {});
  await form.press({
    ok: false,
    nodeError: { failure: { kind: "domain_failure", message }, nodeId: "n1", retryHref: "/nodes/n1/certificates", listHref: "/nodes/n1/certificates" },
  });
  const html = form.html();
  expect(html.split(message)).toHaveLength(2);
  expect(html).not.toContain("nginx -t");
  expect(html).not.toContain("설정 적용 실패");
});

describe("a certificate whose save got no usable answer (M1-3)", () => {
  const error = "정해진 시간 안에 응답이 없어 요청을 중단했습니다.";
  const open: Answer = { ok: false, error, timedOut: true };
  const node = { kind: "node", id: "n1", name: "edge" } as const;
  const create = (target?: typeof node) => () => CertificateForm({
    action: { id: "certificates.createCertificate", args: [] }, defaultEmail: "", cancelHref: "/back", target,
  });
  const edit = (target?: typeof node) => () => CertificateEditForm({
    action: { id: "certificates.updateCertificate", args: [] }, id: "c1", cancelHref: "/back", hasStoredToken: false, target,
    defaults: { alias: "", domains: ["a.example.test"], email: "", staging: false, challengeType: "http-01", dnsProvider: "" },
  });
  const forms: [string, () => ReactNode, string, string, string][] = [
    ["new certificate", create(), "발급 시작 결과를 확인할 수 없습니다",
      "인증서가 이미 만들어졌을 수 있습니다. 다시 시작하기 전에 인증서 목록을 확인하세요.", "인증서 목록"],
    ["new certificate of a node", create(node), "발급 시작 결과를 확인할 수 없습니다",
      "노드에 인증서가 이미 만들어졌을 수 있습니다. 다시 시작하기 전에 노드의 인증서 목록을 확인하세요.", "인증서 목록"],
    ["certificate", edit(), "저장 결과를 확인할 수 없습니다",
      "인증서 설정이 이미 바뀌었을 수 있습니다. 다시 저장하기 전에 인증서 상세를 확인하세요.", "인증서 상세"],
    ["certificate of a node", edit(node), "저장 결과를 확인할 수 없습니다",
      "노드의 인증서 설정이 이미 바뀌었을 수 있습니다. 다시 저장하기 전에 인증서 상세를 확인하세요.", "인증서 상세"],
  ];

  it.each(forms)("%s: says so once, and names the screen to look at", async (_name, view, title, body, label) => {
    const form = mount(view, {});
    expect(form.html()).not.toContain(title);
    await form.press(open);
    const html = form.html();
    expect(html.split(title)).toHaveLength(2);
    // The whole paragraph: the words of this server are a part of those of a node.
    expect(html).toContain(`>${body}<`);
    expect(html).toMatch(new RegExp(`<a[^>]*href="/back"[^>]*>${label}</a>`));
    expect(html).not.toContain(error);
    expect(html).not.toContain("노드에 연결할 수 없습니다");
    expect(html.match(/role="alert"/g)).toHaveLength(1);
  });

  it.each(forms)("%s: keeps the card above the list of a press that was stopped, until the next answer", async (_name, view, title) => {
    const form = mount(view, { email: { value: "ops@example.test" } });
    await form.press(open);
    form.controls.email = { value: "ops@", validity: { typeMismatch: true, badInput: false } };
    expect(await form.press()).toBe(false);
    const html = form.html();
    expect(html.split(title)).toHaveLength(2);
    expect(html.indexOf("data-form-error-summary")).toBeGreaterThan(html.indexOf(title));
    expect(html).not.toContain(error);

    form.controls.email = { value: "ops@example.test", validity: { typeMismatch: false, badInput: false } };
    await form.press({ ok: false, error: "도메인 오류", fieldErrors: { domains: "도메인 오류" } });
    expect(form.html()).not.toContain(title);
    expect(fieldError(form.html(), "cert-domains")).toBe("도메인 오류");
  });
});

describe("a stored Cloudflare token that the chosen way deletes (M1-1)", () => {
  const sure = "저장하면 이 인증서에 저장된 Cloudflare 토큰이 삭제됩니다.";
  const maybe = "이 인증서에 저장된 Cloudflare 토큰이 있으면 저장할 때 삭제됩니다.";
  const edit = (hasStoredToken: boolean | undefined, dnsProvider: "" | "cloudflare") => () => CertificateEditForm({
    action: { id: "certificates.updateCertificate", args: [] }, id: "c1", cancelHref: "/certificates/c1", hasStoredToken,
    defaults: { alias: "", domains: ["a.example.test"], email: "ops@example.test", staging: false, challengeType: "dns-01", dnsProvider },
  });
  const choose = (form: ReturnType<typeof mount>, label: string, value: string) =>
    (form.use((props) => props.label === label).onChange as (value: string) => void)(value);

  it.each([["is stored", true, sure], ["may be stored", undefined, maybe]] as const)(
    "is told below the choice when one %s, and only until Cloudflare is chosen again", (_case, stored, text) => {
      const form = mount(edit(stored, "cloudflare"), {});
      expect(form.html()).not.toContain("삭제됩니다.");
      choose(form, "검증 방식", "http-01");
      // Inside the group of the choice, which is described by it.
      expect(form.html()).toMatch(new RegExp(`<fieldset id="cert-challenge"[^>]*aria-describedby="cert-token-loss"(?:(?!</fieldset>).)*${text}`));
      choose(form, "검증 방식", "dns-01");
      expect(form.html()).not.toContain("삭제됩니다.");
      choose(form, "TXT 자동 등록", "");
      expect(form.html()).toMatch(new RegExp(`id="cert-dns-provider-hint"[^>]*>(?:(?!</fieldset>).)*${text}`));
      expect(form.html().split(text)).toHaveLength(2);
      choose(form, "TXT 자동 등록", "cloudflare");
      expect(form.html()).not.toContain("삭제됩니다.");
    },
  );

  it.each([["none is stored", false, "cloudflare"], ["the node does not say and Cloudflare was not in use", undefined, ""]] as const)(
    "is not mentioned when %s", (_case, stored, provider) => {
      const form = mount(edit(stored, provider), {});
      choose(form, "검증 방식", "http-01");
      expect(form.html()).not.toContain("삭제됩니다.");
    },
  );
});

describe("an order that the browser cannot read as a number (P6-3)", () => {
  const message = "정렬 순서는 정수여야 합니다.";
  const provider = () => ProviderForm({
    mode: "edit",
    defaults: { id: "sso", name: "SSO", issuer: "https://id.example.test", clientId: "client", scope: "openid", enabled: true, sortOrder: 5 },
  });

  it("is told at its field and not sent as 0; a readable one is sent", async () => {
    // 「-」 and 「1e」: the field gives an empty value, and only its validity tells it from a blank.
    const form = mount(provider, { sortOrder: { value: "", badInput: true } });
    expect(await form.press()).toBe(false);
    expect(hooks.submit).not.toHaveBeenCalled();
    expect(fieldError(form.html(), "provider-sort")).toBe(message);
    expect(listed(form.html())).toEqual([message]);

    form.controls.sortOrder = { value: "7", validity: { typeMismatch: false, badInput: false } };
    expect(await form.press()).toBe(true);
    expect(form.html()).not.toContain(message);
  });

  it("leaves an empty order, which means 0, to the API", async () => {
    const form = mount(provider, { sortOrder: { value: "" } });
    expect(await form.press()).toBe(true);
    expect(form.html()).not.toContain(message);
  });
});

describe("a node token typed into a pairing that is refused (P6-5)", () => {
  const emptied = "토큰 칸만 비웠습니다";
  const paste = () => mount(() => NodeForm({ defaultGatewayName: "gw.example.test" }), { token: { value: "nwu_s_fixture" } });

  it("stays when this gateway refused another field, as nothing went to the node", async () => {
    const form = paste();
    await form.press({ ok: false, fieldErrors: { name: "이름은 1~100자로 입력하세요." } });
    expect(form.controls.token!.value).toBe("nwu_s_fixture");
    expect(form.html()).toContain("이름은 1~100자로 입력하세요.");
    expect(form.html()).not.toContain(emptied);
  });

  it.each([
    ["the node refused it", { ok: false, error: "토큰이 유효하지 않거나 해지되었습니다." }],
    ["the node refused another field", { ok: false, error: "입력값이 올바르지 않습니다.", fieldErrors: { gatewayName: "게이트웨이 이름을 입력하세요." } }],
  ] as [string, Answer][])("is emptied, and the form says so, when %s", async (_case, answer) => {
    const form = paste();
    await form.press(answer);
    expect(form.controls.token!.value).toBe("");
    expect(form.html()).toContain(emptied);
  });

  it("does not outlive the try after a kept one, nor the form", async () => {
    const form = paste();
    const refusal = { ok: false, fieldErrors: { name: "이름은 1~100자로 입력하세요." } };
    await form.press(refusal);
    await form.press("moved on");
    expect(form.controls.token!.value).toBe("");

    const left = paste();
    await left.press(refusal);
    left.unmount();
    expect(left.controls.token!.value).toBe("");
  });
});

describe("passwords typed into a form that is refused (P6-6)", () => {
  const forms = [
    ["first administrator", SetupForm, ["password", "confirmPassword"], "email"],
    ["new user", UserForm, ["password", "confirmPassword"], "email"],
    ["token issue", () => TokenForm({
      kind: "user", hasPassword: true, scopes: ["config:read"], basePath: "/account/tokens", action: { id: "account.tokens.issue", args: [] },
    }), ["currentPassword"], "name"],
    ["2FA enrolment", () => TwoFactorEnroll({ hasPassword: true, secret: "fixture", qrDataUrl: "data:image/png;base64," }), ["currentPassword"], "code"],
  ] as [string, () => ReactNode, string[], string][];
  const fill = (view: () => ReactNode, names: string[]) =>
    mount(view, Object.fromEntries(names.map((name) => [name, { value: "fixture-1" }])));
  const values = (form: ReturnType<typeof mount>, names: string[]) => names.map((name) => form.controls[name]!.value);

  it.each(forms)("%s: stay when the refusal does not name them", async (_name, view, names, other) => {
    const form = fill(view, names);
    await form.press({ ok: false, error: "입력값이 올바르지 않습니다.", fieldErrors: { [other]: "칸 오류" } });
    expect(values(form, names)).toEqual(names.map(() => "fixture-1"));
  });

  const emptied: [string, string, () => ReactNode, string[], Answer | "moved on"][] = [];
  for (const [name, view, names, other] of forms) {
    for (const named of names) {
      emptied.push([name, `${named} is named`, view, names, {
        ok: false, error: "입력값이 올바르지 않습니다.", fieldErrors: { [other]: "칸 오류", [named]: "칸 오류" },
      }]);
    }
    emptied.push([name, "no field is named", view, names, { ok: false, error: "실패가 잦아 잠시 차단되었습니다. 15분 뒤에 다시 시도하세요." }]);
    emptied.push([name, "the command moved on", view, names, "moved on"]);
  }
  it.each(emptied)("%s: are emptied when %s", async (_name, _case, view, names, answer) => {
    const form = fill(view, names);
    await form.press(answer);
    expect(values(form, names)).toEqual(names.map(() => ""));
  });

  it("new user: a blank email is told together with the unequal confirmation, and both passwords stay", async () => {
    const form = mount(UserForm, { email: { value: " " }, password: { value: "fixture-1" }, confirmPassword: { value: "fixture-2" } });
    expect(await form.press()).toBe(false);
    expect(listed(form.html())).toEqual(["올바른 이메일 형식을 입력하세요.", "비밀번호가 일치하지 않습니다."]);
    expect(values(form, ["password", "confirmPassword"])).toEqual(["fixture-1", "fixture-2"]);
  });

  it("new user: an email that is there is not named with the unequal confirmation", async () => {
    const form = mount(UserForm, { email: { value: "a@example.test" }, password: { value: "fixture-1" }, confirmPassword: { value: "fixture-2" } });
    expect(await form.press()).toBe(false);
    expect(listed(form.html())).toEqual(["비밀번호가 일치하지 않습니다."]);
  });
});
