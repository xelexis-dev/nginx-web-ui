"use client";

import { focusFormErrorLink, orderedErrors } from "@/components/form-errors";
import { useSecretFields } from "@/lib/form-refusal";
import { useFormErrorFocus } from "@/lib/use-form-error-focus";
import { useActionState, useState } from "react";
import Link from "next/link";
import {
  TextInput,
  buttonClassName,
  Button,
  Select,
  Banner,
  Checkbox,
  Field,
  Card,
  FormStack,
  FormBar,
  formFieldsClassName,
} from "@repo/ui";
import type { ActionState } from "./types";
import { useApiAction } from "@/lib/use-api-action";
import summary from "@/components/form-errors.module.css";
import styles from "./nodes.module.css";

const INITIAL: ActionState = { ok: false };
const FIELD_IDS: Record<string, string> = {
  name: "node-name",
  baseUrl: "node-base-url",
  gatewayName: "node-gateway-name",
  role: "node-role",
  allowInsecureTls: "node-allow-insecure-tls",
  token: "node-token",
};

export interface NodeFormProps {
  /**
   * `gatewayName` 필드의 기본값(`appSettings.publicBaseUrl` 의 호스트 부분,
   * `new/page.tsx` 가 `hostOfPublicBaseUrl` 로 계산해 넘긴다). 설정이 비어
   * 있으면 빈 문자열 — 그러면 사용자가 직접 채워야 한다(추측해서 채우지 않는다).
   */
  defaultGatewayName?: string;
}

/**
 * `/nodes/new` 의 페어링 폼: 이름 / 주소 / 이 게이트웨이의 이름 / 토큰 등급 /
 * 자체서명 허용 / **액세스 토큰 한 칸**.
 *
 * **그 토큰은 여기서 만드는 것이 아니다.** 연결할 **그 노드의** 관리자 패널 →
 * 액세스 토큰에서 `node:pair` 권한으로 발급한 서버 토큰을 붙여넣는다. 이
 * 게이트웨이의 `/admin/tokens` 에서 만든 토큰은 **다른 게이트웨이가 우리를 자기
 * 노드로 붙일 때** 쓰는 것이라 여기서는 아무 효과가 없다(그리고 그 값은 하필
 * 우리 서버의 제어권을 넘기는 자격증명이다). 방향은 `api/v1/pair/route.ts:46-52`
 * 가 정본이다 — 그 라우트는 **노드 쪽에서** 돈다.
 *
 * **「이름」과 「이 게이트웨이의 이름」은 반대 방향이다** — 전자는 우리가 이
 * 노드를 부르는 이름(`nodes.name`), 후자는 그 노드가 **우리를** 부를 이름
 * (`gatewayName`, 노드의 「연결된 게이트웨이」 목록·감사 기록에 찍힌다). 하나로
 * 합치면 노드 쪽 감사에 그 노드 자신의 이름을 가진 게이트웨이가 찍히는 사고가
 * 난다 — 반드시 별도 필드로 받는다.
 *
 * 성공하면 `pairNode` 가 새 노드의 상세 페이지로 리다이렉트한다 — 이 컴포넌트는
 * `ok: true` 를 볼 일이 없다. 필드 검증·페어링 실패만 `useActionState` 로
 * 돌아온다.
 *
 * ── 실패해도 입력을 잃지 않는다 ─────────────────────────────────────────────
 *
 * **`<form action={서버액션}>` 은 제출이 끝나면 React 가 폼을 리셋한다.** 그래서
 * 제어되지 않는 입력은 `defaultValue` 가 있든 없든 **전부 비워진다** — 연결이
 * 거부될 때마다 사용자가 이름·주소·게이트웨이 이름을 다시 치게 된다.
 * (예전에는 `baseUrl` 만 살아남았는데, 그건 http 경고 때문에 우연히 제어형이었을
 * 뿐이다.) 그래서 다시 칠 값들을 전부 여기서 들고 있는다.
 *
 * **토큰은 일부러 상태로 들고 있지 않는다** — 비밀번호·TOTP 를 들고 있지 않던 것과
 * **같은 논거이고, 토큰에서 더 무겁다.** 이 값은 페어링 요청 한 번에만 쓰이고
 * 어디에도 저장되지 않는다는 것이 이 화면의 약속인데(아래 안내 문구), 상태에
 * 남기면 그 평문이 실패한 뒤에도 브라우저 메모리와 리렌더되는 마크업에 계속
 * 살아 있는다. 서버 쪽에서 닫아 둔 평문 축을 화면에서 되여는 짓이다.
 * 그래서 **제어하지 않는다**(`value`/`onChange` 없음 → 제출 뒤 reset 처리에서 직접 비운다).
 * 대신 **다시 붙여넣어야 한다는 것을 화면이 말해 준다** — 안 그러면 「입력이
 * 지워졌다」는 같은 버그로 읽힌다.
 *
 * **노드로 보내기 전에 거절된 제출은 예외다.** 이 게이트웨이가 칸만 지적하고
 * `error` 는 비워 보낸 답이면 토큰은 쓰이지 않았다. 칸에 그대로 두고, 비웠다는
 * 말도 하지 않는다.
 */
export function NodeForm({ defaultGatewayName = "" }: NodeFormProps) {
  const { action, ref } = useSecretFields(
    useApiAction<ActionState>({ id: "nodes.pairNode", args: [] }),
    ["token"],
    (answer) => !answer.error,
  );
  const [state, formAction, pending] = useActionState(action, INITIAL);
  const [name, setName] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [gatewayName, setGatewayName] = useState(defaultGatewayName);
  const [role, setRole] = useState("editor");
  const [allowInsecureTls, setAllowInsecureTls] = useState(false);

  const showInsecureHttpWarning = /^http:\/\//i.test(baseUrl.trim());
  // 필드에 붙지 않는 실패(연결 거부·자기 자신 등록 등). 폼 **맨 위**에 그린다.
  const generalError = state.error ?? null;
  const fieldErrors = orderedErrors(state.fieldErrors, FIELD_IDS);
  const hasError = Boolean(generalError || fieldErrors.length);

  const focusError = useFormErrorFocus(state);

  return (
    <form
      action={formAction}
      onSubmit={focusError}
      ref={ref}
      noValidate
      className={styles.formStack}
    >
      {hasError ? (
        <div key={state.attempt} data-wide>
          <Banner tone="error" role="alert" title="노드를 연결하지 못했습니다">
            {generalError ? <p>{generalError}</p> : null}
            {fieldErrors.map(([field, message]) => (
              <div key={field}>
                {FIELD_IDS[field] ? (
                  <a className={summary.errorLink} href={`#${FIELD_IDS[field]}`} onClick={(event) => focusFormErrorLink(event, field, FIELD_IDS[field])}>
                    {message}
                  </a>
                ) : message}
              </div>
            ))}
            {generalError ? (
              <p>
                입력값은 그대로 두었습니다. <strong>토큰 칸만 비웠습니다</strong>{" "}
                — 다시 붙여넣고 연결을 다시 시도하세요.
              </p>
            ) : null}
          </Banner>
        </div>
      ) : null}
      <FormStack>
        <Card
          id="node-connection"
          title="노드"
          errorCount={
            Object.keys(state.fieldErrors ?? {}).filter(
              (key) => key !== "token",
            ).length
          }
        >
          <div className={formFieldsClassName()} data-rollout-form-grid>
            <Field
              label="이름"
              htmlFor="node-name"
              error={state.fieldErrors?.name}
            >
              <TextInput
                name="name"
                placeholder="office-node-1"
                maxLength={100}
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
              />
            </Field>

            <Field
              label="주소"
              htmlFor="node-base-url"
              hint={
                state.fieldErrors
                  ?.baseUrl ? undefined : showInsecureHttpWarning ? (
                  <p className={styles.hintWarning}>
                    평문 http입니다. 신뢰할 수 있는 경로가 아니면 https를 쓰세요.
                  </p>
                ) : (
                  "http:// 또는 https://를 포함하세요."
                )
              }
              error={state.fieldErrors?.baseUrl}
            >
              <TextInput
                name="baseUrl"
                placeholder="https://node.example.com"
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                required
              />
            </Field>

            <Field
              label="이 게이트웨이의 이름"
              htmlFor="node-gateway-name"
              error={state.fieldErrors?.gatewayName}
            >
              <TextInput
                name="gatewayName"
                value={gatewayName}
                onChange={(e) => setGatewayName(e.target.value)}
                placeholder="nginx.example.com"
                maxLength={100}
                required
              />
            </Field>

            <Field
              label="토큰 등급"
              htmlFor="node-role"
              error={state.fieldErrors?.role}
            >
              <Select
                name="role"
                value={role}
                onChange={setRole}
                options={[
                  { value: "admin", label: "admin" },
                  { value: "editor", label: "editor" },
                  { value: "viewer", label: "viewer" },
                ]}
                aria-label="토큰 등급"
              />
            </Field>

            <Checkbox
              data-wide
              id="node-allow-insecure-tls"
              name="allowInsecureTls"
              value="true"
              checked={allowInsecureTls}
              onChange={(e) => setAllowInsecureTls(e.target.checked)}
              label="자체 서명 인증서 허용 (https 인증서를 검증하지 않음)"
            />
          </div>
        </Card>
        <Card
          id="node-credential"
          title="노드의 액세스 토큰"
          errorCount={state.fieldErrors?.token ? 1 : 0}
        >
          {/*
        토큰 칸은 전폭이다 — 값이 길어서(`nwu_s_` + base64url) 반 칸에 넣으면
        붙여넣은 것이 한눈에 안 들어온다.

        **`value`/`onChange` 가 없는 것이 의도다.** 위 문서의 평문 논거대로,
        제출 뒤에는 `useSecretFields` 가 이 칸을 비운다.
      */}
          <Field
            label="액세스 토큰"
            htmlFor="node-token"
            hint={state.fieldErrors?.token ? undefined : "연결할 노드에서 node:pair 권한으로 발급한 토큰을 붙여넣으세요."}
            error={state.fieldErrors?.token}
            wide
          >
            <TextInput
              name="token"
              type="password"
              placeholder="nwu_s_…"
              autoComplete="off"
              spellCheck={false}
              required
            />
          </Field>
        </Card>
      </FormStack>
      <FormBar>
        <Link
          href="/nodes"
          className={buttonClassName({ variant: "secondary" })}
        >
          취소
        </Link>
        <Button type="submit" pending={pending} pendingLabel="연결 중…">
          노드 연결
        </Button>
      </FormBar>
    </form>
  );
}
