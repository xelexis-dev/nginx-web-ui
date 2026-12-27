"use client";
import { useFormErrorFocus } from "@/lib/use-form-error-focus";
import { Card, CardFoot, FormStack } from "@repo/ui";
import adminStyles from "@/app/admin/admin-pages.module.css";
import resourceStyles from "@/components/resource-layout.module.css";
import { FormErrors, formError } from "@/components/form-errors";
import { useActionState, useState } from "react";
import {
  Banner,
  TextInput,
  Button,
  Field,
  formFieldsClassName,
} from "@repo/ui";
import { useApiAction } from "@/lib/use-api-action";
import type { GeneralSettingsState } from "./form-types";

const INITIAL: GeneralSettingsState = { ok: false };

/**
 * 알림 링크를 절대 URL 로 만들기 위한 앱 주소.
 *
 * 배경 스윕에는 HTTP 요청이 없어 호스트를 스스로 알 수 없고, Discord embed 와 메일
 * 본문은 상대 URL 을 쓸 수 없다 — 그래서 설정으로 받는다. 비워두면 링크가 상대경로로
 * 나가고 Discord·메일은 링크를 붙이지 않는다(알림 자체는 정상 발송된다).
 */
export function BaseUrlForm({ defaultValue }: { defaultValue: string }) {
  const [state, action, pending] = useActionState(
    useApiAction<GeneralSettingsState>({
      id: "admin.settings.updatePublicBaseUrl",
      args: [],
    }),
    INITIAL,
  );
  const focusError = useFormErrorFocus(state);
  const [value, setValue] = useState(defaultValue);

  return (
    <form className={resourceStyles.form} action={action} onSubmit={focusError}>
      <FormErrors errors={state.fieldErrors} />
      <FormStack>
        <Card
          footer={
            <CardFoot>
              <Button type="submit" variant="secondary" pending={pending} pendingLabel="저장 중…">
                저장
              </Button>
            </CardFoot>
          }
          id="admin-base-url"
          title={<>앱 주소</>}
          errorCount={
            Object.values(state.fieldErrors ?? {}).filter(Boolean).length
          }
        >
          <div className={adminStyles.body}>
            <div className={formFieldsClassName()}>
              <Field
                label="주소"
                htmlFor="public-base-url"
                optional
                error={state.fieldErrors?.publicBaseUrl}
                wide
              >
                <TextInput
                  name="publicBaseUrl"
                  value={value}
                  onChange={(e) => setValue(e.target.value)}
                  placeholder="https://nginx.example.com"
                />
              </Field>
            </div>

            {formError(state) ? (
              <Banner
                tone={"error"}
                title={<>저장 실패: {state.error}</>}
                role="alert"
              ></Banner>
            ) : null}
            {state.ok && state.message ? (
              <Banner
                tone={"success"}
                title={<>{state.message}</>}
                role="status"
              ></Banner>
            ) : null}
          </div>
        </Card>
      </FormStack>
    </form>
  );
}
