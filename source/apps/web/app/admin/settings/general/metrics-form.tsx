"use client";
import { useFormErrorFocus } from "@/lib/use-form-error-focus";
import { Card, CardFoot, FormStack } from "@repo/ui";
import adminStyles from "@/app/admin/admin-pages.module.css";
import resourceStyles from "@/components/resource-layout.module.css";
import { FormErrors, formError } from "@/components/form-errors";
import { useActionState, useState } from "react";
import {
  Banner,
  TextArea,
  TextInput,
  Button,
  Field,
  formFieldsClassName,
} from "@repo/ui";
import { useApiAction } from "@/lib/use-api-action";
import type { GeneralSettingsState } from "./form-types";

const INITIAL: GeneralSettingsState = { ok: false };

export function MetricsForm({
  defaultRetentionDays,
  defaultExcludedHosts,
}: {
  defaultRetentionDays: string;
  defaultExcludedHosts: string;
}) {
  const [state, action, pending] = useActionState(
    useApiAction<GeneralSettingsState>({
      id: "admin.settings.updateMetrics",
      args: [],
    }),
    INITIAL,
  );
  const focusError = useFormErrorFocus(state);
  const [days, setDays] = useState(defaultRetentionDays);
  const [hosts, setHosts] = useState(defaultExcludedHosts);

  return (
    <form className={resourceStyles.form} action={action} onSubmit={focusError}>
      <FormErrors
        errors={state.fieldErrors}
        targets={{ metricsRetentionDays: "metrics-retention-days", metricsExcludedHosts: "metrics-excluded-hosts" }}
      />
      <FormStack>
        <Card
          footer={
            <CardFoot>
              <Button type="submit" variant="secondary" pending={pending} pendingLabel="저장 중…">
                저장
              </Button>
            </CardFoot>
          }
          id="admin-metrics"
          title="접속 지표"
          errorCount={
            Object.values(state.fieldErrors ?? {}).filter(Boolean).length
          }
        >
          <div className={adminStyles.body}>
            <div className={formFieldsClassName()}>
              <Field
                label="보존 기간 (일)"
                htmlFor="metrics-retention-days"
                hint="비우면 무제한"
                error={state.fieldErrors?.metricsRetentionDays}
              >
                <TextInput
                  name="metricsRetentionDays"
                  inputMode="numeric"
                  value={days}
                  onChange={(e) => setDays(e.target.value)}
                />
              </Field>

              <Field
                label="집계 제외 도메인"
                htmlFor="metrics-excluded-hosts"
                hint="한 줄에 하나"
                error={state.fieldErrors?.metricsExcludedHosts}
              >
                <TextArea
                  name="metricsExcludedHosts"
                  rows={4}
                  value={hosts}
                  onChange={(e) => setHosts(e.target.value)}
                  placeholder={"admin.example.com\nnginx.example.com"}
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
