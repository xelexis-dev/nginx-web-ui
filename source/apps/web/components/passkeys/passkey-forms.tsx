"use client";

import { useActionState, useId, useState } from "react";
import Link from "next/link";
import type { BasicFormState } from "@repo/contracts";
import {
  Card,
  FormStack,
  FormBar,
  Banner,
  Button,
  Field,
  Icon,
  TextInput,
  buttonClassName,
  formFieldsClassName,
} from "@repo/ui";
import { formErrorSummary, useFormErrorFocus } from "@/lib/use-form-error-focus";
import { useApiAction } from "@/lib/use-api-action";
import { usePasskeyCeremony } from "@/lib/passkey-client";
import type { PasskeyListView, PasskeyRowView } from "@/lib/passkey-api";
import { FormErrors, formError } from "@/components/form-errors";
import styles from "./passkeys.module.css";

/** What a try that did not register says: a refusal is an alert, a cancel or a known device a status. */
const ANSWER = '[role="alert"],[role="status"]';

export function RegisterPasskeyForm({ data }: { data: PasskeyListView }) {
  const id = useId();
  const ceremony = usePasskeyCeremony("registration");
  const waiting = ceremony.phase === "waiting";
  // The phase and not the API's answer: the browser's own refusals and a cancel leave the answer empty.
  const focusError = useFormErrorFocus(ceremony.phase, {
    failed: ceremony.phase !== "idle" && !waiting,
    target: (form) => formErrorSummary(form) ?? form.querySelector<HTMLElement>(ANSWER),
  });
  const disabled =
    !data.availability.available ||
    !data.hasPassword ||
    data.passkeys.length >= 10 ||
    !ceremony.supported;
  return (
    <form
      noValidate
      onSubmit={(event) => {
        if (!disabled && !waiting) {
          focusError(event);
          void ceremony.submit(new FormData(event.currentTarget));
        }
        event.preventDefault();
      }}
    >
      <FormStack>
        <FormErrors
          errors={ceremony.result.fieldErrors}
          targets={{ name: `${id}-name`, currentPassword: `${id}-password` }}
        />
        <Card
          id={`${id}-register-card`}
          title="패스키"
          errorCount={ceremony.result.fieldErrors?.name ? 1 : 0}
        >
          <div className={formFieldsClassName({ columns: 2 })}>
            <Field
              label="이름"
              htmlFor={`${id}-name`}
              required
              error={ceremony.result.fieldErrors?.name}
              hint="최대 64자"
            >
              <TextInput
                name="name"
                placeholder="업무용 노트북"
                maxLength={64}
                required
                disabled={waiting || disabled}
              />
            </Field>
            <Field
              label="등록 주소"
              htmlFor={`${id}-address`}
            >
              <TextInput value={data.currentAddress ?? "—"} readOnly />
            </Field>
          </div>
        </Card>
        <Card
          id={`${id}-confirmation-card`}
          errorCount={ceremony.result.fieldErrors?.currentPassword ? 1 : 0}
          title="본인 확인"
        >
          <div className={formFieldsClassName({ columns: 2 })}>
            <Field
              label="현재 비밀번호"
              htmlFor={`${id}-password`}
              required
              error={ceremony.result.fieldErrors?.currentPassword}
            >
              <TextInput
                name="currentPassword"
                type="password"
                autoComplete="current-password"
                required
                disabled={waiting || disabled}
              />
            </Field>
            {!ceremony.supported ? (
              <p data-wide className={styles.hint}>
                이 브라우저에서는 패스키를 등록할 수 없습니다. 지원하는
                브라우저로 다시 접속하세요.
              </p>
            ) : null}
            {waiting ? (
              <div data-wide>
                <Banner tone="info" title="기기에서 확인하세요." />
              </div>
            ) : null}
            {ceremony.phase === "cancelled" ? (
              <p data-wide className={styles.hint} role="status">
                패스키 등록을 취소했습니다. 다시 시도할 수 있습니다.
              </p>
            ) : null}
            {ceremony.phase === "duplicate" ? (
              <div data-wide>
                <Banner
                  tone="warning"
                  title="이 기기에는 이미 등록된 패스키가 있습니다"
                />
              </div>
            ) : null}
            {formError(ceremony.result) ? (
              <div data-wide>
                <Banner
                  tone="error"
                  role="alert"
                  title={ceremony.result.error}
                />
              </div>
            ) : ceremony.phase === "failed" && !ceremony.result.error ? (
              <div data-wide>
                <Banner
                  tone="error"
                  role="alert"
                  title="패스키를 등록하지 못했습니다. 다시 시도하세요."
                />
              </div>
            ) : null}
          </div>
        </Card>
        <FormBar>
          {waiting ? (
            <Button type="button" variant="secondary" onClick={ceremony.cancel}>
              취소
            </Button>
          ) : (
            <Link
              href="/account/passkeys"
              className={buttonClassName({ variant: "secondary" })}
            >
              취소
            </Link>
          )}
          <Button type="submit" disabled={waiting || disabled}>
            <Icon name={waiting ? "pending" : "fingerprint"} />
            {waiting ? "기기 확인 중" : "패스키 등록"}
          </Button>
        </FormBar>
      </FormStack>
    </form>
  );
}

export function RenamePasskeyForm({ row }: { row: PasskeyRowView }) {
  const id = useId();
  const [state, action, pending] = useActionState(
    useApiAction<BasicFormState>({ id: "account.passkeys.rename", args: [] }),
    { ok: false },
  );
  const focusError = useFormErrorFocus(state);
  // Controlled: a form action resets uncontrolled fields, and a refused name must stay to be corrected.
  const [name, setName] = useState(row.name);
  return (
    <form action={action} onSubmit={focusError} noValidate>
      <input type="hidden" name="id" value={row.id} />
      <FormStack>
        <FormErrors errors={state.fieldErrors} targets={{ name: `${id}-name` }} />
        <Card
          id={`${id}-rename-card`}
          title="이름"
          errorCount={
            Object.values(state.fieldErrors ?? {}).filter(Boolean).length
          }
        >
          <div className={formFieldsClassName({ columns: 2 })}>
            <Field
              label="이름"
              htmlFor={`${id}-name`}
              required
              error={state.fieldErrors?.name}
              hint="최대 64자"
            >
              <TextInput
                name="name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                maxLength={64}
                required
              />
            </Field>
            {formError(state) ? (
              <Banner tone="error" role="alert" title={state.error} data-wide />
            ) : null}
          </div>
        </Card>
        <FormBar>
          <Link
            href={`/account/passkeys/${encodeURIComponent(row.id)}`}
            className={buttonClassName({ variant: "secondary" })}
          >
            취소
          </Link>
          <Button type="submit" pending={pending} pendingLabel="변경 중…">
            이름 변경
          </Button>
        </FormBar>
      </FormStack>
    </form>
  );
}
