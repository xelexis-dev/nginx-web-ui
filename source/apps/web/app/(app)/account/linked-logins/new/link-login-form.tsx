"use client";

import { useFormErrorFocus } from "@/lib/use-form-error-focus";
import Link from "next/link";
import { useActionState } from "react";
import {
  Button, Card, Field, FormBar, FormStack, Select, buttonClassName, formFieldsClassName,
} from "@repo/ui";
import { FormErrors } from "@/components/form-errors";
import styles from "@/components/resource-layout.module.css";
import { useApiAction } from "@/lib/use-api-action";
import type { AccountState } from "../../form-types";
import { IdentityCheck } from "../../identity-check";

export function LinkLoginForm({
  options,
  defaultProvider,
  hasPassword,
}: {
  options: { label: string; value: string }[];
  defaultProvider: string;
  hasPassword: boolean;
}) {
  const [state, formAction, pending] = useActionState(
    useApiAction<AccountState>({ id: "account.startLink", args: [] }),
    { ok: false },
  );
  const focusError = useFormErrorFocus(state);

  return (
    <form action={formAction} onSubmit={focusError} className={styles.form} noValidate>
      <FormErrors errors={state.fieldErrors} targets={{ currentPassword: "link-current-password" }} />
      <FormStack>
        <Card id="link-provider" title="외부 로그인">
          <div className={formFieldsClassName({ columns: 2 })}>
            <Field label="공급자" htmlFor="link-provider-id">
              <Select name="providerId" options={options} defaultValue={defaultProvider} />
            </Field>
          </div>
        </Card>
        <IdentityCheck inputId="link-current-password" hasPassword={hasPassword} state={state} />
        <FormBar note={hasPassword ? undefined : "로그인 후 10분 안에만 연결할 수 있습니다."}>
          <Link href="/account/linked-logins" className={buttonClassName({ variant: "secondary" })}>
            취소
          </Link>
          <Button type="submit" pending={pending} pendingLabel="연결 중…">연결</Button>
        </FormBar>
      </FormStack>
    </form>
  );
}
