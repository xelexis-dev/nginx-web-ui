"use client";
import { useBrowserRefusal, useSecretFields, wrongEmail } from "@/lib/form-refusal";
import { Card, FormStack, FormBar, formFieldsClassName } from "@repo/ui";
import resourceStyles from "@/components/resource-layout.module.css";
import { FormErrors, formError } from "@/components/form-errors";
import { useActionState, useState } from "react";
import Link from "next/link";
import {
  TextInput,
  buttonClassName,
  Button,
  Select,
  Field,
  Banner,
} from "@repo/ui";
import type { BasicFormState as ActionState } from "@repo/contracts";
import { useApiAction } from "@/lib/use-api-action";

const INITIAL: ActionState = { ok: false };
const WRONG_EMAIL = "올바른 이메일 형식을 입력하세요.";

/**
 * Create page form for a new user (email, password, role). On success
 * `createUser` redirects to the new user's detail page — this component
 * never sees an `ok: true` result. Only field-validation / email-uniqueness
 * errors round-trip back here via `useActionState`.
 */
export function UserForm() {
  const { action, ref } = useSecretFields(
    useApiAction<ActionState>({ id: "admin.users.create", args: [] }),
    ["password", "confirmPassword"],
  );
  const [answer, formAction, pending] = useActionState(action, INITIAL);
  const [email, setEmail] = useState("");
  const [role, setRole] = useState("viewer");
  const { state, onSubmit } = useBrowserRefusal(answer, (field) => {
    const errors = wrongEmail(field, WRONG_EMAIL);
    if (field("password")?.value !== field("confirmPassword")?.value) {
      errors.confirmPassword = "비밀번호가 일치하지 않습니다.";
      // This is the whole answer, as the API is not asked: a blank email is told with it.
      if (!field("email")?.value.trim()) errors.email = WRONG_EMAIL;
    }
    return errors;
  });

  return (
    <form
      ref={ref}
      action={formAction}
      noValidate
      className={resourceStyles.form}
      onSubmit={onSubmit}
    >
      <FormErrors
        errors={state.fieldErrors}
        targets={{ email: "user-email", password: "user-password", confirmPassword: "user-password-confirm", role: "user-role" }}
      />
      <FormStack>
        <Card
          id="admin-user-create"
          title={<>사용자</>}
          errorCount={
            Object.values(state.fieldErrors ?? {}).filter(Boolean).length
          }
        >
          <div className={formFieldsClassName({ columns: 2 })}>
            <div className={formFieldsClassName({ columns: 1 })}>
              <Field
                label="이메일"
                htmlFor="user-email"
                error={state.fieldErrors?.email}
              >
                <TextInput
                  name="email"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  type="email"
                  placeholder="user@example.com"
                  autoComplete="off"
                  required
                />
              </Field>

              <Field
                label="비밀번호"
                htmlFor="user-password"
                hint="8자 이상, 영문·숫자 포함"
                error={state.fieldErrors?.password}
              >
                <TextInput
                  name="password"
                  type="password"
                  autoComplete="new-password"
                  minLength={8}
                  required
                />
              </Field>

              <Field
                label="비밀번호 확인"
                htmlFor="user-password-confirm"
                error={state.fieldErrors?.confirmPassword}
              >
                <TextInput
                  name="confirmPassword"
                  type="password"
                  autoComplete="new-password"
                  minLength={8}
                  required
                />
              </Field>

              <Field
                label="역할"
                htmlFor="user-role"
                hint={role === "viewer" ? "viewer도 로그에서 모든 사이트의 요청 주소를 볼 수 있습니다." : undefined}
                error={state.fieldErrors?.role}
              >
                <Select
                  name="role"
                  value={role}
                  onChange={setRole}
                  options={[
                    { value: "admin", label: "admin" },
                    { value: "editor", label: "editor" },
                    { value: "viewer", label: "viewer" },
                  ]}
                  aria-label="역할"
                />
              </Field>
            </div>

            {formError(state) ? (
              <Banner tone="error" role="alert" title={state.error} data-wide />
            ) : null}
          </div>
        </Card>
        <FormBar>
          <Link
            href="/admin/users"
            className={buttonClassName({ variant: "secondary" })}
          >
            취소
          </Link>
          <Button type="submit" pending={pending} pendingLabel="저장 중…">
            저장
          </Button>
        </FormBar>
      </FormStack>
    </form>
  );
}
