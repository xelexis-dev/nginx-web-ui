"use client";
import { useFormErrorFocus } from "@/lib/use-form-error-focus";
import { Card, CardFoot, FormStack, formFieldsClassName } from "@repo/ui";
import resourceStyles from "@/components/resource-layout.module.css";
import { FormErrors, formError } from "@/components/form-errors";
import { useActionState, useRef, useState } from "react";
import { TextInput, Button, Select, Field, Banner } from "@repo/ui";
import type { Role, BasicFormState as ActionState } from "@repo/contracts";
import { useApiAction } from "@/lib/use-api-action";

const INITIAL: ActionState = { ok: false };
const ROLE_OPTIONS: Role[] = ["admin", "editor", "viewer"];

/**
 * Edit page for one user: combines the 역할 변경 (role change) and
 * 비밀번호 재설정 (password reset) forms. Each is an independent
 * `useActionState` — submitting one never touches the other — and both
 * redirect back to the detail page (`/admin/users/[id]`) on success via their
 * server action (`updateUserRole` / `resetPassword`). Only field-validation
 * and the last-admin-demotion guard round-trip back here as errors.
 */
export function EditUserForms({
  id,
  currentRole,
  hasPassword,
}: {
  id: string;
  currentRole: Role;
  /** false 면 비밀번호 재설정 폼을 아예 렌더하지 않는다 — 그 계정에 비밀번호를
   *  만들어 주면 "로그인 문은 공급자 하나뿐"이라는 설계가 깨진다. 서버 액션에도
   *  같은 가드가 있다(UI 만 숨기면 폼을 직접 던져 우회된다). */
  hasPassword: boolean;
}) {
  const [roleState, roleAction, rolePending] = useActionState(
    useApiAction<ActionState>({ id: "admin.users.updateRole", args: [] }),
    INITIAL,
  );
  const [passwordState, passwordAction, passwordPending] = useActionState(
    useApiAction<ActionState>({ id: "admin.users.resetPassword", args: [] }),
    INITIAL,
  );
  const [mismatch, setMismatch] = useState<Record<string, string> | null>(null);
  const focusMismatch = useFormErrorFocus(mismatch, { failed: Boolean(mismatch) });
  const focusError = useFormErrorFocus(passwordState);
  const focusRoleError = useFormErrorFocus(roleState);
  const passwordRef = useRef<HTMLInputElement>(null);
  const confirmRef = useRef<HTMLInputElement>(null);
  // The API's older answer was about other values: after a stopped submit only the browser's error is drawn.
  const passwordErrors = mismatch ?? passwordState.fieldErrors;

  return (
    <FormStack>
      {!hasPassword ? (
        <Banner
          tone="info"
          title="외부 로그인 전용 계정이라 비밀번호를 재설정할 수 없습니다."
        />
      ) : null}
      <form action={roleAction} onSubmit={focusRoleError} className={resourceStyles.form}>
        <FormErrors errors={roleState.fieldErrors} />
        <FormStack>
          <Card
            footer={
              <CardFoot>
                <Button
                  type="submit"
                  variant="secondary"
                  pending={rolePending}
                  pendingLabel="저장 중…"
                >
                  역할 저장
                </Button>
              </CardFoot>
            }
            id="admin-user-edit-0"
            title={<>역할 변경</>}
            errorCount={
              Object.values(roleState.fieldErrors ?? {}).filter(Boolean).length
            }
          >
            <div className={formFieldsClassName({ columns: 2 })}>
              <input type="hidden" name="id" value={id} />

              <Field
                label="역할"
                htmlFor="edit-user-role"
                error={roleState.fieldErrors?.role}
              >
                <Select
                  name="role"
                  defaultValue={currentRole}
                  options={ROLE_OPTIONS.map((role) => ({
                    value: role,
                    label: role,
                  }))}
                  aria-label="역할"
                />
              </Field>
              {formError(roleState) ? (
                <Banner
                  tone="error"
                  role="alert"
                  title={roleState.error}
                  data-wide
                />
              ) : null}
            </div>
          </Card>
        </FormStack>
      </form>

      {hasPassword ? (
        <form
          action={passwordAction}
          noValidate
          className={resourceStyles.form}
          onSubmit={(event) => {
            if (passwordRef.current?.value !== confirmRef.current?.value) {
              focusMismatch(event);
              event.preventDefault();
              setMismatch({ confirmPassword: "비밀번호가 일치하지 않습니다." });
              return;
            }
            setMismatch(null);
            focusError(event);
          }}
        >
          <FormErrors
            errors={passwordErrors}
            targets={{ password: "edit-user-password", confirmPassword: "edit-user-password-confirm" }}
          />
          <FormStack>
            <Card
              footer={
                <CardFoot>
                  <Button
                    type="submit"
                    variant="secondary"
                    pending={passwordPending}
                    pendingLabel="저장 중…"
                  >
                    비밀번호 재설정
                  </Button>
                </CardFoot>
              }
              id="admin-user-edit-1"
              title={<>비밀번호 재설정</>}
              description="비밀번호를 재설정하면 이 사용자의 액세스 토큰도 모두 해지됩니다."
              errorCount={Object.values(passwordErrors ?? {}).filter(Boolean).length}
            >
              <div className={formFieldsClassName({ columns: 2 })}>
                <input type="hidden" name="id" value={id} />

                <div className={formFieldsClassName({ columns: 1 })}>
                  <Field
                    label="새 비밀번호"
                    htmlFor="edit-user-password"
                    hint="8자 이상, 영문·숫자 포함"
                    error={passwordErrors?.password}
                  >
                    <TextInput
                      ref={passwordRef}
                      name="password"
                      type="password"
                      autoComplete="new-password"
                      minLength={8}
                      required
                    />
                  </Field>
                  <Field
                    label="새 비밀번호 확인"
                    htmlFor="edit-user-password-confirm"
                    error={passwordErrors?.confirmPassword}
                  >
                    <TextInput
                      ref={confirmRef}
                      name="confirmPassword"
                      type="password"
                      autoComplete="new-password"
                      minLength={8}
                      required
                    />
                  </Field>
                </div>
                {formError({ ...passwordState, fieldErrors: passwordErrors }) ? (
                  <Banner
                    tone="error"
                    role="alert"
                    title={passwordState.error}
                    data-wide
                  />
                ) : null}
              </div>
            </Card>
          </FormStack>
        </form>
      ) : null}
    </FormStack>
  );
}
