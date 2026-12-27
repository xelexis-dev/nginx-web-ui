import { renderToStaticMarkup } from "react-dom/server";
import type { FormEvent, ReactElement } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { useBrowserRefusal } from "./form-refusal";
import { formErrorControl, useFormErrorFocus } from "./use-form-error-focus";

// The hooks of the form keep their values here between two renders; an effect runs when its state is a new one.
const hooks = vi.hoisted(() => ({
  at: 0,
  slots: [] as unknown[],
  effects: [] as (() => void)[],
  submit: (_event: FormEvent<HTMLFormElement>) => {},
  errors: undefined as Record<string, string> | undefined,
}));
vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react")>()),
  useState: (initial: unknown) => {
    const at = hooks.at++;
    if (!(at in hooks.slots)) hooks.slots[at] = initial;
    return [hooks.slots[at], (next: unknown) => { hooks.slots[at] = next; }];
  },
  useRef: (initial: unknown) => {
    const at = hooks.at++;
    return hooks.slots[at] ??= { current: initial };
  },
  useEffect: (effect: () => void, deps: unknown[]) => {
    const at = hooks.at++;
    const before = hooks.slots[at] as unknown[] | undefined;
    hooks.slots[at] = deps;
    if (!before || deps.some((dep, index) => !Object.is(dep, before[index]))) hooks.effects.push(effect);
  },
}));

const initial = { ok: false };
const refusal = { ok: false, error: "거절", fieldErrors: { name: "이름을 입력하세요." } };

// Capture the same submit handler without a browser or React DOM event dispatcher.
function TestForm({ state }: { state: object }) {
  hooks.submit = useFormErrorFocus(state);
  return null;
}

/** A form whose email the browser refuses while `wrong` names it. */
function CheckedForm({ state: answer, wrong }: { state: { ok: boolean }; wrong: Record<string, string> }) {
  const { state, onSubmit } = useBrowserRefusal<{ ok: boolean; fieldErrors?: Record<string, string> }>(answer, () => wrong);
  hooks.submit = onSubmit;
  hooks.errors = state.fieldErrors;
  return null;
}

function show(form: ReactElement) {
  hooks.at = 0;
  hooks.effects = [];
  renderToStaticMarkup(form);
  for (const effect of hooks.effects) effect();
}

function result(state: object) {
  show(<TestForm state={state} />);
}

function fixture() {
  const body = {};
  const submitButton = {};
  const document = { body, activeElement: submitButton };
  const alert = {
    matches: () => false, hasAttribute: () => false, parentElement: null,
    scrollIntoView: vi.fn(), focus: vi.fn(),
  };
  const oldAlert = { focus: vi.fn() };
  const form = {
    ownerDocument: document, isConnected: true, elements: { namedItem: () => null },
    querySelector: (selector: string) => selector === "[data-form-error-summary]"
      ? { closest: () => alert } : oldAlert,
  };
  const submit = (defaultPrevented = false) => hooks.submit({
    currentTarget: form, defaultPrevented, preventDefault: () => {},
  } as unknown as FormEvent<HTMLFormElement>);
  return { document, form, alert, oldAlert, submit };
}

beforeEach(() => { hooks.slots = []; });

it("uses the summary once per refused submit, including a second identical refusal", () => {
  const { document, alert, oldAlert, submit } = fixture();
  result(initial);
  submit();
  document.activeElement = document.body;
  result(refusal);
  result(refusal);
  submit();
  result({ ...refusal });

  expect(alert.scrollIntoView).toHaveBeenCalledTimes(2);
  expect(alert.focus).toHaveBeenCalledTimes(2);
  expect(alert.focus).toHaveBeenCalledWith({ preventScroll: true });
  expect(oldAlert.focus).not.toHaveBeenCalled();
});

it("goes to the errors of a submit that the browser stopped, and to those of the API after the corrected one", () => {
  const { document, alert, submit } = fixture();
  const button = document.activeElement;
  const wrong = { email: "올바른 이메일을 입력하세요." };
  /** One press with what `check` finds, up to the answer; the browser drops the focus of the waiting button. */
  const press = (before: { ok: boolean }, found: Record<string, string>, answer = before) => {
    document.activeElement = button;
    show(<CheckedForm state={before} wrong={found} />);
    submit();
    document.activeElement = document.body;
    show(<CheckedForm state={before} wrong={found} />);
    if (answer !== before) show(<CheckedForm state={answer} wrong={found} />);
  };

  press(initial, wrong);
  expect(alert.focus).toHaveBeenCalledTimes(1);
  expect(hooks.errors).toEqual(wrong);

  press(initial, {}, refusal);
  expect(alert.focus).toHaveBeenCalledTimes(2);
  expect(hooks.errors).toEqual(refusal.fieldErrors);

  press(refusal, wrong);
  expect(alert.focus).toHaveBeenCalledTimes(3);
  expect(hooks.errors).toEqual(wrong);
});

it("ignores initial results, a blocked submit, moved focus, detached forms and success", () => {
  const { document, form, alert, submit } = fixture();
  result(refusal);
  result(initial);
  submit(true);
  result(refusal);
  submit();
  document.activeElement = {};
  result({ ...refusal });
  submit();
  form.isConnected = false;
  result({ ...refusal });
  form.isConnected = true;
  submit();
  result({ ok: true });

  expect(alert.focus).not.toHaveBeenCalled();
});

it.each([
  ["a refusal", { ok: false, error: "거절" }],
  ["a node error", { ok: false, nodeError: { kind: "unreachable" } }],
])("goes to the answer of the form, not to a refused copy in front of it: %s", (_name, state) => {
  const { form, alert, submit } = fixture();
  const copyRefused = {
    ...alert, focus: vi.fn(),
    closest: (selector: string) => selector === '[data-variant="secret"]' ? {} : null,
  };
  const answer = { ...alert, closest: () => null };
  Object.assign(form, {
    querySelector: (selector: string) => selector === "[data-form-error-summary]" ? null : copyRefused,
    querySelectorAll: (selector: string) => selector.includes('[role="alert"]') ? [copyRefused, answer] : [],
  });
  result(initial);
  submit();
  result(state);

  expect(copyRefused.focus).not.toHaveBeenCalled();
  expect(alert.focus).toHaveBeenCalledExactlyOnceWith({ preventScroll: true });
});

it("goes to the pressed button of a group, and to its first one when none is pressed", () => {
  vi.stubGlobal("CSS", { escape: (value: string) => value });
  try {
    const button = (pressed: boolean) => ({
      matches: (selector: string) => pressed && selector === 'button[aria-pressed="true"]',
      closest: () => null,
    });
    const group = (...buttons: ReturnType<typeof button>[]) => ({
      querySelector: (selector: string) => selector === "#cert-challenge"
        ? { matches: () => false, querySelectorAll: () => buttons } : null,
      querySelectorAll: () => [],
    }) as unknown as HTMLFormElement;
    const first = button(false);
    const pressed = button(true);

    expect(formErrorControl(group(first, pressed), "dnsToken", "cert-challenge")).toBe(pressed);
    expect(formErrorControl(group(first, button(false)), "dnsToken", "cert-challenge")).toBe(first);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("uses the first enabled button in a dropdown wrapper without using its role", () => {
  vi.stubGlobal("CSS", { escape: (value: string) => value });
  try {
    const disabled = { matches: () => true };
    const trigger = { matches: () => false, closest: () => null };
    const hidden = {
      matches: (selector: string) => selector === 'input[type="hidden"]',
      parentElement: { querySelectorAll: () => [disabled, trigger] },
    };
    const form = {
      querySelector: () => null,
      querySelectorAll: (selector: string) => selector === '[name="role"]' ? [hidden] : [],
    } as unknown as HTMLFormElement;

    expect(formErrorControl(form, "role")).toBe(trigger);
    expect(formErrorControl(form, "missing")).toBeUndefined();
  } finally {
    vi.unstubAllGlobals();
  }
});
