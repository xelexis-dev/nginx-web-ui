"use client";
import { Card, CardFoot, FormStack } from "@repo/ui";
import resourceStyles from "@/components/resource-layout.module.css";
import { FormErrors } from "@/components/form-errors";
import { useActionState, useState } from "react";
import { Banner, Switch, Button } from "@repo/ui";
import type { BasicFormState as PolicyState } from "@repo/contracts";
import { useApiAction } from "@/lib/use-api-action";

const INITIAL: PolicyState = { ok: false };

/**
 * 역할별 2FA 강제 정책 토글. 저장 시 변경된 역할군은 재로그인이 강제되어(서버가
 * sessionVersion 증가) 새 정책이 즉시 반영된다 — 본인이 포함되면 다음 이동에서
 * 로그인 화면으로 이동한다.
 */
export function SecurityForm({
  requireAdmin,
  requireUser,
  requireOauth,
}: {
  requireAdmin: boolean;
  requireUser: boolean;
  requireOauth: boolean;
}) {
  const [state, formAction, pending] = useActionState(
    useApiAction<PolicyState>({
      id: "admin.security.updateTwoFactorPolicy",
      args: [],
    }),
    INITIAL,
  );
  const [admin, setAdmin] = useState(requireAdmin);
  const [user, setUser] = useState(requireUser);
  const [oauth, setOauth] = useState(requireOauth);

  return (
    <form action={formAction} className={resourceStyles.form}>
      <FormErrors errors={state.fieldErrors} />
      <FormStack>
        <Card
          footer={
            <CardFoot>
              <Button type="submit" variant="secondary" pending={pending} pendingLabel="저장 중…">
                정책 저장
              </Button>
            </CardFoot>
          }
          id="admin-security"
          title={<>2단계 인증 강제</>}
          errorCount={
            Object.values(state.fieldErrors ?? {}).filter(Boolean).length
          }
        >
          <input type="hidden" name="require2faAdmin" value={String(admin)} />
          <input type="hidden" name="require2faUser" value={String(user)} />
          <input type="hidden" name="require2faOauth" value={String(oauth)} />
          {(
            [
              ["관리자 계정", admin, setAdmin],
              ["일반 계정", user, setUser],
              ["OAuth 로그인", oauth, setOauth],
            ] as const
          ).map(([target, checked, set]) => (
            <div key={target} data-span="4">
              <Switch
                checked={checked}
                onCheckedChange={set}
                label={`${target} 2단계 인증 강제`}
                visibleLabel={target}
              />
            </div>
          ))}
          {state.ok ? (
            <Banner
              tone={"success"}
              title={<>정책이 저장되었습니다.</>}
              role="status"
            >
              <p>
                정책이 변경된 사용자는 다시 로그인해야 합니다. 내 계정도 해당하면 로그인 화면으로 이동합니다.
              </p>
            </Banner>
          ) : null}
          {state.error ? (
            <Banner tone="error" role="alert" title={state.error} data-wide />
          ) : null}
        </Card>
      </FormStack>
    </form>
  );
}
