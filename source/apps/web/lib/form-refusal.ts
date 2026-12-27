"use client";

import { useCallback, useRef, useState, type FormEvent } from "react";
import { useFormErrorFocus } from "./use-form-error-focus";

type Answer = { ok: boolean; fieldErrors?: Record<string, string> };
type Field = (name: string) => HTMLInputElement | null;

/** An address that the browser's own `type="email"` refuses, in the API's words. A blank one is the API's to name. */
export function wrongEmail(field: Field, message: string): Record<string, string> {
  return field("email")?.validity.typeMismatch ? { email: message } : {};
}

/** Rust certificate API marker for preserving the stored DNS provider token. */
export const KEEP_DNS_TOKEN = "__keep__";

/**
 * What a certificate form does not send as a Cloudflare token. Spaces alone and a typed marker would be read as «none»
 * or «keep the stored one». Once a typed token is gone or unproven (`due`), an empty field would mean the same, and
 * nobody could tell that from a save with the new token: the form asks for it once more. `typed` is the field's own
 * value, as that is what the request takes.
 */
export function wrongDnsToken(typed: string, due: boolean): Record<string, string> {
  const token = typed.trim();
  if (token === KEEP_DNS_TOKEN || (typed && !token)) return { dnsToken: "올바른 토큰을 입력하세요." };
  return due && !typed ? { dnsToken: "이번에는 보내지 않았습니다. 토큰을 다시 입력하세요." } : {};
}

/**
 * Whether the answer names fields, and none of `secrets`: those were not judged, so what was typed
 * there stays for the next try. A command that moved on answers with the state before it.
 */
export function refusedElsewhere<T extends Answer>(previous: T, answer: T, secrets: readonly string[]) {
  const wrong = Object.entries(answer.fieldErrors ?? {}).flatMap(([name, message]) => (message ? [name] : []));
  return answer !== previous && wrong.length > 0 && !wrong.some((name) => secrets.includes(name));
}

/**
 * Stops a submit on what only the browser sees. The forms are `noValidate`, so that the API names
 * every blank at once; a value the browser refuses may still pass there, or arrive as an empty one.
 * `state` is what the form draws: the API's answer, or after a stopped submit only the fields that
 * `check` named. The older answer was about other values, and the next one names again what is still
 * wrong. A form that sends an emptied field as «keep the old one» gets no such answer and has to go on
 * naming that field itself (`CertificateEditForm`). Focus goes to the errors in both cases.
 */
export function useBrowserRefusal<T extends Answer>(answer: T, check: (field: Field) => Record<string, string>) {
  const [refusal, setRefusal] = useState<Answer | null>(null);
  const focusRefusal = useFormErrorFocus(refusal);
  const focusAnswer = useFormErrorFocus(answer);
  const state = refusal ? (refusal as T) : answer;

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    const { elements } = event.currentTarget;
    const fieldErrors = check((name) => elements.namedItem(name) as HTMLInputElement | null);
    if (Object.keys(fieldErrors).length === 0) {
      setRefusal(null);
      focusAnswer(event);
      return;
    }
    focusRefusal(event);
    event.preventDefault();
    setRefusal({ ok: false, fieldErrors });
  }

  return { state, onSubmit };
}

/**
 * For a form with `secrets` that the page does not hold in state. React resets a form after every
 * answer; this one keeps its values, and only the secrets are emptied. They stay as well when the
 * answer refused other fields only. A form whose secret can be used up by then also passes `unused`.
 */
export function useSecretFields<T extends Answer>(
  submit: (previous: T, form: FormData) => Promise<T>,
  secrets: readonly string[],
  unused?: (answer: T) => boolean,
) {
  const names = useRef(secrets);
  const keep = useRef(false);

  // The reset follows the answer, so what it may leave is noted before the answer is returned.
  async function action(previous: T, form: FormData) {
    keep.current = false;
    const answer = await submit(previous, form);
    keep.current = refusedElsewhere(previous, answer, secrets) && (unused?.(answer) ?? true);
    return answer;
  }

  // The same function at every render: a new one would run the cleanup, and empty the fields, each time.
  const ref = useCallback((form: HTMLFormElement | null) => {
    if (!form) return;
    const empty = () => {
      for (const name of names.current) {
        const field = form.querySelector<HTMLInputElement>(`input[name="${name}"]`);
        if (field) field.value = "";
      }
    };
    form.onreset = (event) => {
      event.preventDefault();
      if (!keep.current) empty();
    };
    return () => {
      empty();
      form.onreset = null;
    };
  }, []);

  return { action, ref };
}
