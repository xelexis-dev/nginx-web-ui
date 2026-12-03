"use client";
import { Card, CardFoot, FormStack, SettingRows, SettingRow } from "@repo/ui";
import adminStyles from "@/app/admin/admin-pages.module.css";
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
              <Button type="submit" variant="secondary" disabled={pending}>
                {pending ? "저장 중..." : "정책 저장"}
              </Button>
            </CardFoot>
          }
          id="admin-security"
          title={<>2FA 강제</>}
          errorCount={
            Object.values(state.fieldErrors ?? {}).filter(Boolean).length
          }
        >
          <div className={adminStyles.body}>
            <input type="hidden" name="require2faAdmin" value={String(admin)} />
            <input type="hidden" name="require2faUser" value={String(user)} />
            <input type="hidden" name="require2faOauth" value={String(oauth)} />

            <SettingRows>
              <SettingRow
                label="관리자 계정 2FA"
                action={
                  <Switch
                    checked={admin}
                    onCheckedChange={setAdmin}
                    label="관리자 계정 2FA 강제"
                    visibleLabel="강제"
                  />
                }
              />
              <SettingRow
                label="일반 계정 2FA"
                action={
                  <Switch
                    checked={user}
                    onCheckedChange={setUser}
                    label="일반 계정 2FA 강제"
                    visibleLabel="강제"
                  />
                }
              />
              <SettingRow
                label="OAuth 로그인 2FA"
                action={
                  <Switch
                    checked={oauth}
                    onCheckedChange={setOauth}
                    label="OAuth 로그인 2FA 강제"
                    visibleLabel="강제"
                  />
                }
              />
            </SettingRows>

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
          </div>
        </Card>
      </FormStack>
    </form>
  );
}
