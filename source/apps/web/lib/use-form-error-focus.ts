"use client";

import { useEffect, useRef, type FormEvent } from "react";

type FormFailure = {
  ok?: boolean;
  error?: string;
  fieldErrors?: Record<string, string>;
  nodeError?: unknown;
};

const CONTROL = 'input:not([type="hidden"]),textarea,select,button';

function usable(element: HTMLElement) {
  return !element.matches(":disabled") && !element.closest("[hidden],[inert]");
}

export function formErrorControl(form: HTMLFormElement, name: string, id = name) {
  const target = form.querySelector<HTMLElement>(`#${CSS.escape(id)}`);
  const controls = target?.matches(CONTROL)
    ? [target]
    : Array.from(target?.querySelectorAll<HTMLElement>(CONTROL) ?? []);
  const selected = controls.find(
    (control) => control.matches('button[aria-pressed="true"]') && usable(control),
  );
  const byId = selected ?? controls.find(usable);
  if (byId) return byId;

  for (const field of form.querySelectorAll<HTMLElement>(`[name="${CSS.escape(name)}"]`)) {
    if (field.matches(CONTROL) && usable(field)) return field;
    if (!field.matches('input[type="hidden"]') || field.parentElement === form) continue;
    const trigger = Array.from(field.parentElement?.querySelectorAll<HTMLElement>(":scope > button") ?? []).find(usable);
    if (trigger) return trigger;
  }
}

export function focusFormError(element: HTMLElement) {
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    if (parent instanceof HTMLDetailsElement) parent.open = true;
  }
  if (!element.matches(CONTROL) && !element.hasAttribute("tabindex")) element.tabIndex = -1;
  element.scrollIntoView({ block: "center" });
  element.focus({ preventScroll: true });
}

export function formErrorSummary(form: HTMLFormElement) {
  return form.querySelector("[data-form-error-summary]")?.closest<HTMLElement>('[role="alert"]');
}

/** The first answer of the form itself: a secret pane in front of it may still say that its copy was refused. */
function formAnswer(form: HTMLFormElement, selector: string) {
  return Array.from(form.querySelectorAll<HTMLElement>(selector))
    .find((element) => !element.closest('[data-variant="secret"]'));
}

export function useFormErrorFocus(
  state: unknown,
  {
    failed,
    target,
    move,
  }: {
    failed?: boolean;
    target?: (form: HTMLFormElement) => HTMLElement | null | undefined;
    move?: (form: HTMLFormElement, canFocus: () => boolean) => void;
  } = {},
) {
  const submission = useRef<{ form: HTMLFormElement; active: Element | null; handled?: boolean } | null>(null);
  const result = state as FormFailure | null | undefined;

  useEffect(() => {
    const attempt = submission.current;
    if (!attempt || attempt.handled || result?.ok || !(failed ?? (result?.error || result?.nodeError || Object.keys(result?.fieldErrors ?? {}).length))) return;

    attempt.handled = true;
    const { form, active } = attempt;
    const canFocus = () =>
      submission.current === attempt && form.isConnected &&
      (form.ownerDocument.activeElement === form.ownerDocument.body || form.ownerDocument.activeElement === active);
    if (!canFocus()) return;

    if (move) {
      move(form, canFocus);
      return;
    }
    const destination = target ? target(form) :
      formErrorSummary(form) ??
      formAnswer(form, result?.nodeError ? '[role="alert"],[role="status"]' : '[role="alert"]') ??
      Object.keys(result?.fieldErrors ?? {}).flatMap((name) => formErrorControl(form, name) ?? [])
        .sort((a, b) => a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1)[0];
    if (destination) focusFormError(destination);
    // A returned refusal is a new action state, even when its messages repeat.
  }, [state]);

  return (event: FormEvent<HTMLFormElement>) => {
    if (event.defaultPrevented) return;
    const form = event.currentTarget;
    submission.current = { form, active: form.ownerDocument.activeElement };
  };
}
