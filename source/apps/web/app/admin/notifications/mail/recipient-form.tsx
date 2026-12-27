"use client";
import { formErrorSummary, useFormErrorFocus } from "@/lib/use-form-error-focus";
import Link from "next/link";
import { Card, FormStack, FormBar } from "@repo/ui";
import adminStyles from "@/app/admin/admin-pages.module.css";
import resourceStyles from "@/components/resource-layout.module.css";
import { FormErrors, formError } from "@/components/form-errors";
import { useId, useActionState, useState } from "react";
import {
  Banner,
  Switch,
  TextInput,
  Button,
  buttonClassName,
  Checkbox,
  Field,
  FieldGroup,
  formFieldsClassName,
  linkClassName,
} from "@repo/ui";
import { WEBHOOK_EVENT_GROUPS } from "@repo/presentation/webhook";
import { useApiAction } from "@/lib/use-api-action";
import type { MailRecipientState } from "./form-types";
import styles from "../notifications.module.css";

const INITIAL: MailRecipientState = { ok: false };

export interface MailRecipientFormProps {
  mode: "create" | "edit";
  defaults: {
    id?: string;
    label: string;
    address: string;
    enabled: boolean;
    events: string[];
  };
  /** SMTP 가 준비돼 있는가 — 안 되어 있으면 저장은 되지만 메일이 나가지 않는다. */
  smtpReady: boolean;
  smtpProblem?: string | null;
}

const SMTP_SETTINGS = "사이트 설정 › SMTP 설정";

/** API 문장이 부르는 메뉴 이름을 그 화면으로 가는 링크로 만든다. */
export function SmtpMessage({ text }: { text?: string | null }) {
  const [before, after] = (text ?? "").split(SMTP_SETTINGS);
  if (after === undefined) return <>{text}</>;
  return (
    <>
      {before}
      <Link href="/admin/settings/smtp" className={linkClassName()}>{SMTP_SETTINGS}</Link>
      {after}
    </>
  );
}

/** 저장과 테스트가 각자의 배너를 갖는다 — 하나로 합치면 앞선 성공이 뒤의 실패를 가린다. */
function Result({
  state,
  label,
  errorId,
}: {
  state: MailRecipientState;
  label: string;
  errorId: string;
}) {
  if (formError(state)) {
    return (
      <Banner
        id={errorId}
        tone={"error"}
        title={
          <>
            {label} <SmtpMessage text={state.error} />
          </>
        }
        role="alert"
      ></Banner>
    );
  }
  if (state.ok && state.message) {
    return (
      <Banner
        tone={"success"}
        title={<>{state.message}</>}
        role="status"
      ></Banner>
    );
  }
  return null;
}

/**
 * 메일 수신처 생성·수정 폼(같은 컴포넌트, 액션만 다르다). webhook 수신처 폼과 같은
 * 모양이고, 다른 점은 "받는 곳"이 URL 이 아니라 주소라는 것뿐이다.
 *
 * 모든 필드는 제어형이다: React 19 는 form action 이 끝나면 비제어 필드를 리셋한다.
 */
export function MailRecipientForm({
  mode,
  defaults,
  smtpReady,
  smtpProblem,
}: MailRecipientFormProps) {
  const saveAction = useApiAction<MailRecipientState>({
    id:
      mode === "create"
        ? "admin.mailRecipients.create"
        : "admin.mailRecipients.update",
    args: [],
  });
  const [saveState, save, savePending] = useActionState(saveAction, INITIAL);
  const [testState, test, testPending] = useActionState(
    useApiAction<MailRecipientState>({
      id: "admin.mailRecipients.test",
      args: [],
    }),
    INITIAL,
  );

  const [label, setLabel] = useState(defaults.label);
  const [address, setAddress] = useState(defaults.address);
  const [enabled, setEnabled] = useState(defaults.enabled);
  const [events, setEvents] = useState<string[]>(defaults.events);

  const [testing, setTesting] = useState(false);
  const saveErrorId = useId();
  const testErrorId = useId();
  const fieldErrors = (testing ? testState : saveState).fieldErrors;
  const focusSaveError = useFormErrorFocus(saveState, {
    target: (form) => (saveState.fieldErrors ? formErrorSummary(form) : undefined) ??
      form.ownerDocument.getElementById(saveErrorId),
  });
  const focusTestError = useFormErrorFocus(testState, {
    target: (form) => (testState.fieldErrors ? formErrorSummary(form) : undefined) ??
      form.ownerDocument.getElementById(testErrorId),
  });
  const pending = savePending || testPending;

  const toggleEvent = (type: string, on: boolean) => {
    setEvents((prev) =>
      on ? [...new Set([...prev, type])] : prev.filter((e) => e !== type),
    );
  };

  return (
    <form className={resourceStyles.form} onSubmit={(event) => {
      const submitter = (event.nativeEvent as SubmitEvent).submitter;
      const testSubmitted = submitter?.hasAttribute("data-test-action") === true;
      setTesting(testSubmitted);
      if (testSubmitted) focusTestError(event);
      else focusSaveError(event);
    }}>
      <FormErrors errors={fieldErrors} targets={{ address: "mr-address", events: "mr-events" }} />
      <FormStack>
        <Card
          id="admin-recipient"
          title={<>이 주소로 보내기</>}
          actions={
            <Switch
              checked={enabled}
              onCheckedChange={setEnabled}
              label="사용 여부"
              visibleLabel="사용"
            />
          }
          errorCount={Object.values(fieldErrors ?? {}).filter(Boolean).length}
        >
          <div className={adminStyles.body}>
            {defaults.id ? (
              <input type="hidden" name="id" value={defaults.id} />
            ) : null}
            <input type="hidden" name="enabled" value={String(enabled)} />
            {events.map((event) => (
              <input key={event} type="hidden" name="events" value={event} />
            ))}

            {!smtpReady ? (
              <Banner
                tone={"error"}
                title={
                  <>
                    메일이 나가지 않습니다. <SmtpMessage text={smtpProblem} />
                  </>
                }
                role="alert"
              >
              </Banner>
            ) : null}

            <div className={formFieldsClassName()}>
              <Field
                label="수신 주소"
                htmlFor="mr-address"
                error={fieldErrors?.address}
              >
                <TextInput
                  name="address"
                  value={address}
                  onChange={(e) => setAddress(e.target.value)}
                  placeholder="ops@example.com"
                  autoComplete="off"
                />
              </Field>

              <Field
                label="표시 이름"
                htmlFor="mr-label"
                optional
              >
                <TextInput
                  name="label"
                  value={label}
                  onChange={(e) => setLabel(e.target.value)}
                  placeholder="인프라 운영팀"
                />
              </Field>

              <FieldGroup
                id="mr-events"
                legend="받을 사건"
                error={fieldErrors?.events}
                wide
              >
                {WEBHOOK_EVENT_GROUPS.map((group) => (
                  <div key={group.label} className={styles.eventGrid}>
                    {group.events.map((event) => (
                      <Checkbox
                        key={event.type}
                        tile
                        label={`${group.label} · ${event.label}`}
                        description={event.hint || undefined}
                        checked={events.includes(event.type)}
                        onChange={(e) =>
                          toggleEvent(event.type, e.target.checked)
                        }
                      />
                    ))}
                  </div>
                ))}
              </FieldGroup>
            </div>

            <Result errorId={saveErrorId} state={saveState} label="저장 실패:" />
            <Result errorId={testErrorId} state={testState} label="테스트 발송 실패:" />
          </div>
        </Card>
        <FormBar>
          <Link
            href={
              defaults.id
                ? `/admin/notifications/mail/${defaults.id}`
                : "/admin/notifications/mail"
            }
            className={buttonClassName({ variant: "secondary" })}
          >
            취소
          </Link>
          <Button type="submit" formAction={save} disabled={pending} pending={savePending} pendingLabel="저장 중…">
            저장
          </Button>
          <Button
            type="submit"
            formAction={test} data-test-action
            disabled={pending}
            variant="secondary"
            pending={testPending}
            pendingLabel="보내는 중…"
          >
            테스트 발송
          </Button>
        </FormBar>
      </FormStack>
    </form>
  );
}
