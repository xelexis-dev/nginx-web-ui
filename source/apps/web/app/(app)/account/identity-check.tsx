import { Banner, Card, Field, TextInput, formFieldsClassName } from "@repo/ui";
import type { AccountState } from "./form-types";

export function IdentityCheck({
  inputId,
  hasPassword,
  state,
}: {
  inputId: string;
  hasPassword: boolean;
  state: AccountState;
}) {
  const fieldError = state.fieldErrors?.currentPassword;
  const refusal = state.error && !Object.values(state.fieldErrors ?? {}).some(Boolean)
    ? <Banner tone="error" role="alert" title={state.error} />
    : null;

  if (!hasPassword) return refusal;

  return (
    <Card id={`${inputId}-proof`} title="본인 확인" errorCount={fieldError ? 1 : 0}>
      <div className={formFieldsClassName({ columns: 2 })}>
        <Field label="현재 비밀번호" htmlFor={inputId} error={fieldError}>
          <TextInput name="currentPassword" type="password" autoComplete="current-password" required />
        </Field>
        {refusal ? <div data-wide>{refusal}</div> : null}
      </div>
    </Card>
  );
}
