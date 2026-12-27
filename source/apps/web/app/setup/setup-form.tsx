"use client";

import { useBrowserRefusal, useSecretFields, wrongEmail } from "@/lib/form-refusal";
import { useActionState, useState } from "react";
import { TextInput, Button, Field } from "@repo/ui";
import type { BasicFormState } from "@repo/contracts";
import { formError } from "@/components/form-errors";
import { useApiAction } from "@/lib/use-api-action";
import styles from "@/components/auth/auth-screen.module.css";

const INITIAL: BasicFormState = { ok: false };
const ACTION = { id: "setup.createFirstAdmin", args: [] };

/**
 * First-run admin creation form. Reuses the login card styling for a
 * consistent auth-screen look; field/form errors surface via useActionState.
 * On success the action redirects to /login.
 */
export function SetupForm() {
  const { action, ref } = useSecretFields(useApiAction<BasicFormState>(ACTION), ["password", "confirmPassword"]);
  const [answer, formAction, pending] = useActionState(action, INITIAL);
  const { state, onSubmit } = useBrowserRefusal(answer, (field) => wrongEmail(field, "올바른 이메일 형식을 입력하세요."));

  const [email, setEmail] = useState("");
  return (
    <form ref={ref} action={formAction} onSubmit={onSubmit} className={styles.form} noValidate>
      <Field label="관리자 이메일" htmlFor="email" error={state.fieldErrors?.email}>
        <TextInput name="email" value={email} onChange={event => setEmail(event.target.value)} type="email" autoComplete="username" required />
      </Field>
      <Field label="비밀번호" htmlFor="password" hint="8자 이상, 영문·숫자 포함" error={state.fieldErrors?.password}>
        <TextInput name="password" type="password" autoComplete="new-password" required />
      </Field>
      <Field label="비밀번호 확인" htmlFor="confirmPassword" error={state.fieldErrors?.confirmPassword}>
        <TextInput name="confirmPassword" type="password" autoComplete="new-password" required />
      </Field>

      {formError(state) ? (
        <p className={styles.error} role="alert">
          {state.error}
        </p>
      ) : null}

      <Button type="submit" className={styles.submit} pending={pending} pendingLabel="생성 중…">
        관리자 계정 만들기
      </Button>
    </form>
  );
}
