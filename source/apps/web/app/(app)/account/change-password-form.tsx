"use client";

import { useFormErrorFocus } from "@/lib/use-form-error-focus";
import { useActionState, useId } from "react";
import Link from "next/link";
import {
  Card,
  FormStack,
  FormBar,
  buttonClassName,
  linkClassName,
  Banner,
  Field,
  TextInput,
  Button,
  formFieldsClassName,
} from "@repo/ui";
import { useApiAction } from "@/lib/use-api-action";
import type { AccountState } from "./form-types";

import styles from "./account-pages.module.css";
import { FormErrors, formError } from "@/components/form-errors";

const initial: AccountState = { ok: false };

export function ChangePasswordForm() {
  const uid = useId();
  const [state, formAction, pending] = useActionState(
    useApiAction<AccountState>({ id: "account.changePassword", args: [] }),
    initial,
  );
  const focusError = useFormErrorFocus(state);
  return (
    <form action={formAction} onSubmit={focusError} className={styles.form}>
      <FormErrors
        errors={state.fieldErrors}
        targets={{ currentPassword: `${uid}-current`, newPassword: `${uid}-new`, confirmPassword: `${uid}-confirm` }}
      />
      <FormStack>
        <Card
          id="account-password"
          title="비밀번호"
          description={<>비밀번호를 바꿔도 전에 만든 액세스 토큰은 계속 쓸 수 있습니다. 「<Link href="/account/tokens" className={linkClassName()}>액세스 토큰</Link>」에서 확인하고 해지하세요.</>}
          errorCount={
            Object.values(state.fieldErrors ?? {}).filter(Boolean).length
          }
        >
          <div className={formFieldsClassName({ columns: 2 })}>
            {state.ok && (
              <div data-wide>
                <Banner tone="success" title="비밀번호를 변경했습니다." />
              </div>
            )}
            {formError(state) && (
              <div data-wide>
                <Banner tone="error" role="alert" title={state.error} />
              </div>
            )}
            <div className={formFieldsClassName({ columns: 1 })}>
              <Field
                label="현재 비밀번호"
                htmlFor={`${uid}-current`}
                error={state.fieldErrors?.currentPassword}
              >
                <TextInput
                  name="currentPassword"
                  type="password"
                  autoComplete="current-password"
                />
              </Field>
              <Field
                label="새 비밀번호"
                htmlFor={`${uid}-new`}
                hint="8자 이상, 영문·숫자 포함"
                error={state.fieldErrors?.newPassword}
              >
                <TextInput
                  name="newPassword"
                  type="password"
                  autoComplete="new-password"
                />
              </Field>
              <Field
                label="새 비밀번호 확인"
                htmlFor={`${uid}-confirm`}
                error={state.fieldErrors?.confirmPassword}
              >
                <TextInput
                  name="confirmPassword"
                  type="password"
                  autoComplete="new-password"
                />
              </Field>
            </div>
          </div>
        </Card>
        <FormBar>
          <Link
            href="/account"
            className={buttonClassName({ variant: "secondary" })}
          >
            취소
          </Link>
          <Button type="submit" pending={pending} pendingLabel="변경 중…">
            비밀번호 변경
          </Button>
        </FormBar>
      </FormStack>
    </form>
  );
}
