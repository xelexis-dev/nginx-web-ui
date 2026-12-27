"use client";

import { useFormErrorFocus } from "@/lib/use-form-error-focus";
import { useActionState, useState } from "react";
import Link from "next/link";
import {
  TextInput,
  Button,
  Checkbox,
  Field,
  Card,
  FormStack,
  FormBar,
  Banner,
  formFieldsClassName,
  buttonClassName,
} from "@repo/ui";
import { targetLabel } from "@repo/presentation/operations-target";
import type { ActionState } from "../../../../(app)/nodes/types";
import { FormErrors, focusFormErrorLink, orderedErrors } from "@/components/form-errors";
import summary from "@/components/form-errors.module.css";
import { useApiAction } from "@/lib/use-api-action";
import styles from "../../../../(app)/nodes/nodes.module.css";

const INITIAL: ActionState = { ok: false };
const FIELD_IDS: Record<string, string> = {
  name: "node-name",
  baseUrl: "node-base-url",
  allowInsecureTls: "node-allow-insecure-tls",
};

// A stable native ref survives action commits (which suppress React events) and cleans up on detach.
function preserveEditForm(form: HTMLFormElement | null) {
  if (!form) return;
  form.onreset = (event) => event.preventDefault();
  return () => {
    form.onreset = null;
  };
}

export interface NodeEditFormProps {
  id: string;
  defaults: {
    name: string;
    baseUrl: string;
    allowInsecureTls: boolean;
  };
}

/**
 * `/nodes/[id]/edit` 의 수정 폼: 이름 / 주소 / 자체서명 허용, 셋뿐이다.
 *
 * **`node-form.tsx` 를 재사용하지 않는다.** 그 컴포넌트는 `pairNode` 에 묶여 있고
 * 노드 관리자 이메일·비밀번호·TOTP 필드를 품고 있다 — 갈 곳이 없는 비밀값 입력칸을
 * 이 화면에 들이지 않기 위해 별도로 만들었다.
 *
 * 토큰 등급과 「이 게이트웨이의 이름」은 고칠 수 없는 값이라 이 폼에 없다(노드 요약의
 * Facts가 보여 준다) — `updateNode` 도 `name`/`baseUrl`/`allowInsecureTls` 세 필드만 읽는다.
 */
export function NodeEditForm({
  id,
  defaults,
}: NodeEditFormProps) {
  const [state, formAction, pending] = useActionState(
    useApiAction<ActionState>({ id: "nodes.updateNode", args: [] }),
    INITIAL,
  );
  const focusError = useFormErrorFocus(state);

  const [name, setName] = useState(defaults.name);
  const [allowInsecureTls, setAllowInsecureTls] = useState(
    defaults.allowInsecureTls,
  );

  return (
    <>
      <form
        id="node-edit-form"
        action={formAction} onSubmit={focusError}
        ref={preserveEditForm}
        noValidate
        className={styles.formStack}
      >
        <input type="hidden" name="id" value={id} />

        {state.error ? (
          <Banner tone="error" role="alert" title={state.error}>
            {orderedErrors(state.fieldErrors, FIELD_IDS).map(([field, message]) => (
              <div key={field}>
                <a
                  className={summary.errorLink}
                  href={`#${FIELD_IDS[field] ?? "node-connection-heading"}`} onClick={(event) => focusFormErrorLink(event, field, FIELD_IDS[field])}
                >
                  {message}
                </a>
              </div>
            ))}
          </Banner>
        ) : <FormErrors errors={state.fieldErrors} targets={FIELD_IDS} />}
        <FormStack>
          {/* An error takes the hint's place, as before. */}
          <Card
            id="node-connection"
            title="노드"
            errorCount={Object.keys(state.fieldErrors ?? {}).length}
          >
            <div className={formFieldsClassName()} data-rollout-form-grid>
              <Field
                label="이름"
                htmlFor="node-name"
                error={state.fieldErrors?.name}
              >
                <TextInput
                  name="name"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  maxLength={100}
                  required
                />
              </Field>

              <Field
                label="주소"
                htmlFor="node-base-url"
                hint={
                  state.fieldErrors?.baseUrl ? undefined : /^http:\/\//i.test(defaults.baseUrl.trim()) ? (
                    <p className={styles.hintWarning}>
                      평문 http입니다. https로 바꾸려면 연결을 해제하고 새 주소로 다시 연결하세요.
                    </p>
                  ) : (
                    "주소를 바꾸려면 연결을 해제하고 새 주소로 다시 연결하세요."
                  )
                }
                error={state.fieldErrors?.baseUrl}
              >
                <TextInput
                  name="baseUrl"
                  value={defaults.baseUrl}
                  readOnly
                />
              </Field>

              <Checkbox
                data-wide
                id="node-allow-insecure-tls"
                name="allowInsecureTls"
                value="true"
                checked={allowInsecureTls}
                onChange={(event) => setAllowInsecureTls(event.target.checked)}
                label="자체 서명 인증서 허용 (https 인증서를 검증하지 않음)"
              />
            </div>
          </Card>
        </FormStack>
      </form>
      <FormBar
        note={
          <>
            저장 대상: {targetLabel({ kind: "node", id, name: defaults.name })}
          </>
        }
      >
        <Link
          href={`/nodes/${id}`}
          className={buttonClassName({ variant: "secondary" })}
        >
          취소
        </Link>
        <Button type="submit" form="node-edit-form" pending={pending} pendingLabel="저장 중…">
          저장
        </Button>
      </FormBar>
    </>
  );
}
