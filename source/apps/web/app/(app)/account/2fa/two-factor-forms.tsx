"use client";

import { useSecretFields } from "@/lib/form-refusal";
import { useFormErrorFocus } from "@/lib/use-form-error-focus";
import Link from "next/link";
import { useActionState, useState } from "react";
import {
  TextInput,
  Button,
  Field,
  Banner,
  Card,
  CodePane,
  buttonClassName,
  FormStack,
  FormBar,
  formFieldsClassName,
} from "@repo/ui";
import { useApiAction } from "@/lib/use-api-action";
import { SixDigitCodeInput } from "@/components/auth/six-digit-code-input";
import { BackupCodesCard } from "./backup-codes-card";
import type { AccountState, TwoFactorState } from "../form-types";
import { IdentityCheck } from "../identity-check";
import { FormErrors, formError } from "@/components/form-errors";
import styles from "./two-factor.module.css";

const ENROLL_INITIAL: TwoFactorState = { ok: false };
const DISABLE_INITIAL: AccountState = { ok: false };

/** Verify this session with an enrolled authenticator or one unused backup code. */
export function TwoFactorVerify() {
  const [state, formAction, pending] = useActionState(
    useApiAction<AccountState>({ id: "account.verifyTwoFactor", args: [] }),
    DISABLE_INITIAL,
  );
  const focusError = useFormErrorFocus(state);
  const [code, setCode] = useState("");
  const error = state.fieldErrors?.code ?? state.error;

  return (
    <form action={formAction} onSubmit={focusError} className={styles.form} noValidate>
      <FormErrors
        errors={error ? { code: error } : undefined}
        targets={{ code: "verify-code" }}
      />
      <FormStack>
        <Card
          id="two-factor-verify"
          title="인증 코드 확인"
          errorCount={error ? 1 : 0}
        >
          <div className={formFieldsClassName({ columns: 1 })}>
            <Field
              label="인증 코드 또는 백업 코드"
              htmlFor="verify-code"
              error={error}
            >
              <TextInput
                name="code"
                value={code}
                onChange={(event) => setCode(event.target.value)}
                autoComplete="one-time-code"
                autoCapitalize="none"
                spellCheck={false}
                required
              />
            </Field>
          </div>
        </Card>
        <FormBar>
          <Button type="submit" pending={pending} pendingLabel="확인 중…">
            인증 확인
          </Button>
        </FormBar>
      </FormStack>
    </form>
  );
}

/**
 * Enrollment: shows the QR + secret, confirms a code to enable 2FA, then
 * reveals the single-use backup codes exactly once.
 */
export function TwoFactorEnroll({
  secret,
  qrDataUrl,
  hasPassword,
}: {
  secret: string;
  qrDataUrl: string;
  hasPassword: boolean;
}) {
  const { action, ref } = useSecretFields(
    useApiAction<TwoFactorState>({ id: "account.enableTwoFactor", args: [] }),
    ["currentPassword"],
  );
  const [state, formAction, pending] = useActionState(action, ENROLL_INITIAL);
  const focusError = useFormErrorFocus(state);

  if (state.ok && state.backupCodes) {
    return <BackupCodesCard codes={state.backupCodes} />;
  }

  return (
    <form ref={ref} action={formAction} onSubmit={focusError} className={styles.form} noValidate>
      <FormErrors
        errors={state.fieldErrors}
        targets={{ code: "totp-code", currentPassword: "enroll-current-password" }}
      />
      <FormStack>
        <Card id="two-factor-qr" title="1 · QR 스캔">
          <div className={styles.stepBody}>
            <div className={styles.qrBox}>
              {/* next/image 를 쓰지 않는다: data: URI 라 최적화할 원본이 없다(원격 요청도 없다). */}
              <img
                src={qrDataUrl}
                alt="2단계 인증 QR 코드"
                width={220}
                height={220}
                className={styles.qr}
              />
            </div>
            <p className={styles.secretLabel}>또는 이 키를 수동 입력:</p>
            <CodePane
              title="설정 키"
              variant="secret"
              code={secret}
              headingLevel={3}
            />
          </div>
        </Card>

        <Card id="two-factor-confirm" title="2 · 코드 확인" errorCount={state.fieldErrors?.code ? 1 : 0}>
          <div className={formFieldsClassName({ columns: 1 })}>
            <input type="hidden" name="secret" value={secret} />
            <Field label="인증 앱의 6자리 코드" htmlFor="totp-code" error={state.fieldErrors?.code}>
              <SixDigitCodeInput name="code" autoComplete="one-time-code" required />
            </Field>
          </div>
        </Card>
        <IdentityCheck inputId="enroll-current-password" hasPassword={hasPassword} state={state} />
        <FormBar note={hasPassword ? undefined : "로그인 후 10분 안에만 설정할 수 있습니다."}>
          <Link
            href="/account"
            className={buttonClassName({ variant: "secondary" })}
          >
            취소
          </Link>
          <Button type="submit" pending={pending} pendingLabel="확인 중…">
            2단계 인증 설정
          </Button>
        </FormBar>
      </FormStack>
    </form>
  );
}

/** Disable: re-authenticate with the current password, then clear 2FA. */
export function TwoFactorDisable() {
  const [state, formAction, pending] = useActionState(
    useApiAction<AccountState>({ id: "account.disableTwoFactor", args: [] }),
    DISABLE_INITIAL,
  );
  const focusError = useFormErrorFocus(state);

  return (
    <form action={formAction} onSubmit={focusError} className={styles.form} noValidate>
      <FormErrors errors={state.fieldErrors} />
      <FormStack>
        <Banner
          tone="warning"
          title="해제하면 등록한 패스키가 모두 삭제되고 액세스 토큰도 모두 해지됩니다."
        />
        <Card
          id="two-factor-disable"
          title="본인 확인"
          errorCount={
            Object.values(state.fieldErrors ?? {}).filter(Boolean).length
          }
        >
          <div className={formFieldsClassName({ columns: 2 })}>
            <Field
              label="현재 비밀번호"
              htmlFor="disable-current"
              error={state.fieldErrors?.currentPassword}
            >
              <TextInput
                name="currentPassword"
                type="password"
                autoComplete="current-password"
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
            href="/account/2fa"
            className={buttonClassName({ variant: "secondary" })}
          >
            취소
          </Link>
          <Button
            type="submit"
            variant="danger"
            className="nwui-btn-primary"
            pending={pending}
            pendingLabel="해제 중…"
          >
            2단계 인증 해제
          </Button>
        </FormBar>
      </FormStack>
    </form>
  );
}
