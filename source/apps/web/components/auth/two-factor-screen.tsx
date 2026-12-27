"use client";

import { useEffect } from "react";
import { markEnded } from "@/lib/return-screen";
import Link from "next/link";
import { Banner, linkClassName, Field } from "@repo/ui";
import { ApiForm, ApiFormButton } from "@/components/api-form";
import { AuthFrame } from "./auth-frame";
import { SixDigitCodeInput } from "./six-digit-code-input";
import styles from "./auth-screen.module.css";

/**
 * The sign-in screen's second step (/login/2fa), for an account with 2FA whose password was just
 * accepted. No session exists yet: the API holds the pending sign-in (five minutes, a few tries) and
 * this screen carries nothing from the first step. It takes the authenticator's code: exactly six
 * ASCII digits, as text so a leading zero stays (SixDigitCodeInput: nothing else can be typed or
 * pasted, and a paste in another shape is refused whole, never rewritten), so a wrong shape never
 * spends one of the few tries. A
 * backup code has its own screen (/login/2fa/backup, BackupCodeScreen). Presentational only: the page
 * decides the state from the URL; the forms send login.verifyTwoFactor (method totp) and
 * login.cancelTwoFactor.
 *
 * "locked": the API takes no authenticator code for this account for a while, after many wrong ones.
 * The banner says how long and what still works. The code form stays usable, because the lock can end
 * while this screen is open and the API refuses a code without counting it until then.
 */

export type TwoFactorScreenState = "default" | "error" | "locked";

const ERROR_ID = "two-factor-error";
const LOCKED_ID = "two-factor-locked";

export function TwoFactorScreen({ state }: { state: TwoFactorScreenState }) {
  useEffect(markEnded, []);
  const wrongCode = state === "error";
  return (
    <AuthFrame
      title="2단계 인증"
    >
      <div className={styles.stack}>
        {state === "locked" ? (
          <Banner
            id={LOCKED_ID}
            tone="warning"
            title="지금은 인증 앱 코드로 로그인할 수 없습니다."
          >
            <div className={styles.bannerParagraphs}>
              <p>
                이 계정에 틀린 코드가 여러 번 입력되어 잠시 막았습니다. 보통 15분 안에 풀리지만, 틀린 코드가 계속 입력되면 하루 넘게 막힐 수 있습니다. 남은 백업 코드로는 지금 로그인할 수 있습니다. 패스키를 등록했다면 「처음부터 다시 로그인」을 누른 뒤 패스키로 로그인하세요.
              </p>
              <p>
                직접 입력하지 않았다면 다른 사람이 비밀번호를 알고 있을 수 있습니다. 로그인한 뒤 비밀번호를 바꾸세요. 바꾸면 바로 풀립니다. 로그인할 방법이 없으면 관리자에게 비밀번호 재설정을 요청하세요.
              </p>
            </div>
          </Banner>
        ) : null}
        <ApiForm focusErrors
          action={{ id: "login.verifyTwoFactor", args: [] }}
          className={styles.form}
        >
          <input type="hidden" name="method" value="totp" />
          <Field
            label="인증 앱의 6자리 코드"
            htmlFor="totp"
            // The focus starts in this field, and a banner that is there from the start may not be announced.
            describedBy={wrongCode ? ERROR_ID : state === "locked" ? LOCKED_ID : undefined}
          >
            <SixDigitCodeInput
              name="totp"
              autoComplete="one-time-code"
              spellCheck={false}
              required
              autoFocus
              aria-invalid={wrongCode || undefined}
            />
          </Field>
          {wrongCode ? (
            <p className={styles.error} id={ERROR_ID} role="alert">
              코드가 올바르지 않습니다. 인증 앱의 6자리 코드를 다시 입력하세요.
            </p>
          ) : null}

          <ApiFormButton className={styles.submit} pendingLabel="확인 중…">
            인증 확인
          </ApiFormButton>
        </ApiForm>

        <p className={styles.altMethod}>
          <Link href="/login/2fa/backup" className={linkClassName({ variant: "back" })}>
            백업 코드로 인증
          </Link>
        </p>

        {/* A separate form: starting again sends no code, and the API forgets the pending sign-in. */}
        <ApiForm action={{ id: "login.cancelTwoFactor", args: [] }}>
          <ApiFormButton
            variant="secondary"
            className={styles.fullWidth}
            pendingLabel="처리 중…"
          >
            처음부터 다시 로그인
          </ApiFormButton>
        </ApiForm>
      </div>
    </AuthFrame>
  );
}
