"use client";

import { useEffect, useState } from "react";
import {
  Banner,
  Button,
  Field,
  Icon,
  TextInput,
} from "@repo/ui";
import { markEnded, useSignInNotice } from "@/lib/return-screen";
import { usePasskeyCeremony } from "@/lib/passkey-client";
import { ApiForm, ApiFormButton } from "@/components/api-form";
import { AuthFrame } from "./auth-frame";
import styles from "./auth-screen.module.css";

/**
 * The sign-in screen's first step: email and password. An account with 2FA then
 * goes to its own second step (/login/2fa, TwoFactorScreen); nothing here asks for the code.
 * Presentational only: the page decides the state from the URL and passes the providers, and each
 * form sends its real command (login.loginAction, login.oauthSignIn) through ApiForm.
 */

/** Which message the screen shows. Pending approval wins over any error (the page decides). */
export type LoginScreenState =
  "default" | "pending" | "error" | "disabled" | "expired" | "passkey-error" |
  "external-cancelled" | "external-failed";
export interface LoginScreenProvider {
  id: string;
  name: string;
}

const ERROR_TEXT: Partial<Record<LoginScreenState, string>> = {
  error: "이메일 또는 비밀번호가 올바르지 않습니다.",
  disabled: "비활성화된 계정입니다. 관리자에게 문의하세요.",
  "external-cancelled": "외부 로그인이 취소되었습니다. 다시 시도하거나 다른 방법으로 로그인하세요.",
  "external-failed": "외부 로그인에 실패했습니다. 잠시 후 다시 시도하세요.",
};
const ERROR_ID = "login-error";

export function LoginScreen({
  state,
  providers,
  passkeyAvailable,
}: {
  state: LoginScreenState;
  providers: LoginScreenProvider[];
  passkeyAvailable?: boolean;
}) {
  const passkey = usePasskeyCeremony(
    "sign-in",
    state === "passkey-error" ? "failed" : "idle",
  );
  const showPasskey =
    passkeyAvailable && (passkey.supported || state === "passkey-error");
  const [email, setEmail] = useState("");
  const notice = useSignInNotice();
  useEffect(markEnded, []);
  const errorText = ERROR_TEXT[state];
  const credentialError = state === "error";

  return (
    <AuthFrame title="로그인">
      <div className={styles.stack}>
        {state === "pending" ? (
          <Banner tone="info" title="계정이 만들어졌습니다.">
            <strong>관리자가 승인한 뒤에</strong> 이용할 수 있습니다.
          </Banner>
        ) : null}
        {state === "default" && notice === "ended" ? (
          <Banner tone="info" role="status" title="로그아웃했습니다.">
            다시 로그인하면 보던 화면으로 돌아갑니다.
          </Banner>
        ) : state === "default" && notice === "policy" ? (
          <Banner tone="info" role="status" title="정책이 저장되었습니다.">
            내 계정에도 적용되어 다시 로그인해야 합니다.
          </Banner>
        ) : state === "default" && (notice === "providerOff" || notice === "providerGone") ? (
          <Banner tone="info" role="status" title={notice === "providerOff" ? "공급자 사용을 중지했습니다." : "공급자를 삭제했습니다."}>
            내 계정도 연결되어 있어 로그아웃되었습니다.
          </Banner>
        ) : null}
        {/* The second step ended without signing in: five minutes passed, the code was wrong too
            often, it was cancelled, a limit was reached, or the account changed meanwhile (signed out
            elsewhere, password or 2FA changed, disabled). Not a password error: fields not marked. */}
        {state === "expired" ? (
          <Banner tone="warning" title="로그인을 처음부터 다시 하세요.">
            2단계 인증을 마치지 못했습니다.
          </Banner>
        ) : null}

        <ApiForm focusErrors
          action={{ id: "login.loginAction", args: [] }}
          className={styles.form}
        >
          <Field
            label="이메일"
            htmlFor="email"
            required
            describedBy={credentialError ? ERROR_ID : undefined}
          >
            {(control) => (
              <TextInput
                {...control}
                name="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                type="email"
                autoComplete="email"
                placeholder="name@example.com"
                required
                aria-invalid={credentialError || undefined}
              />
            )}
          </Field>
          <Field
            label="비밀번호"
            htmlFor="password"
            required
            describedBy={credentialError ? ERROR_ID : undefined}
          >
            {(control) => (
              <TextInput
                {...control}
                name="password"
                type="password"
                autoComplete="current-password"
                required
                aria-invalid={credentialError || undefined}
              />
            )}
          </Field>

          {errorText ? (
            <p className={styles.error} id={ERROR_ID} role="alert">
              {errorText}
            </p>
          ) : null}

          <ApiFormButton className={styles.submit} pendingLabel="로그인 중…">
            <span>로그인</span>
            <Icon name="logIn" />
          </ApiFormButton>
        </ApiForm>

        {showPasskey || providers.length > 0 ? (
          <div className={styles.divider}>
            <span>또는</span>
          </div>
        ) : null}
        {showPasskey ? (
          <div className={styles.passkey}>
            {passkey.supported ? (
              <Button
                type="button"
                variant="secondary"
                className={styles.passkeyButton}
                disabled={passkey.phase === "waiting"}
                onClick={() => void passkey.submit(new FormData())}
              >
                <Icon
                  name={passkey.phase === "waiting" ? "pending" : "tokens"}
                />
                {passkey.phase === "waiting"
                  ? "기기에서 확인하세요"
                  : "패스키로 로그인"}
              </Button>
            ) : null}
            <p
              className={`${styles.passkeyStatus} ${passkey.phase === "failed" ? styles.error : ""}`}
              role="status"
            >
              {passkey.phase === "waiting" ? (
                <Button type="button" variant="ghost" size="sm" onClick={passkey.cancel}>취소</Button>
              ) : passkey.phase === "cancelled" ? (
                "로그인을 취소했습니다. 다시 시도하거나 비밀번호로 로그인하세요."
              ) : passkey.phase === "failed" ? (
                "패스키를 확인하지 못했습니다. 다시 시도하세요."
              ) : null}
            </p>
          </div>
        ) : null}
        {providers.length > 0 ? (
          <div className={styles.providers}>
            {providers.map((provider) => (
              <ApiForm
                key={provider.id}
                action={{ id: "login.oauthSignIn", args: [] }}
              >
                <input type="hidden" name="providerId" value={provider.id} />
                <ApiFormButton
                  variant="secondary"
                  className={styles.providerButton}
                  pendingLabel="로그인 중…"
                >
                  <Icon name="tokens" />
                  {provider.name} 로그인
                </ApiFormButton>
              </ApiForm>
            ))}
          </div>
        ) : null}
      </div>
    </AuthFrame>
  );
}
