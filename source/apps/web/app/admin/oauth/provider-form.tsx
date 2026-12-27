"use client";
import { useBrowserRefusal } from "@/lib/form-refusal";
import { Card, FormStack, FormBar } from "@repo/ui";
import adminStyles from "@/app/admin/admin-pages.module.css";
import resourceStyles from "@/components/resource-layout.module.css";
import { FormErrors, formError } from "@/components/form-errors";
import { useActionState, useState } from "react";
import Link from "next/link";
import {
  TextInput,
  buttonClassName,
  Button,
  Switch,
  Field,
  Banner,
  CodePane,
  formFieldsClassName,
} from "@repo/ui";
import { useApiAction } from "@/lib/use-api-action";
import type { ProviderFormState } from "./form-types";
import { useStopQuestion } from "./provider-toggle";

const INITIAL: ProviderFormState = { ok: false };

// The API keeps the stored secret when it receives this marker.
const KEEP_SECRET = "__keep__";
// The IDs the API accepts (it also reserves `credentials`): another one never becomes an address.
const PROVIDER_ID = /^(?!credentials$)[a-z0-9][a-z0-9-]{0,63}$/;

export interface ProviderDefaults {
  id: string;
  name: string;
  issuer: string;
  clientId: string;
  scope: string;
  enabled: boolean;
  sortOrder: number;
}

export function ProviderForm({
  mode,
  defaults,
  linkedUsers = 0,
  callbackUrl,
  appUrl,
}: {
  mode: "create" | "edit";
  defaults?: ProviderDefaults;
  /** 연결된 사용자 수. 있으면 「사용」을 끄고 저장하기 전에 묻는다. */
  linkedUsers?: number;
  /** 운영자가 공급자 쪽에 등록해야 하는 주소. 수정 화면은 API 가 준 것을 보인다. */
  callbackUrl?: string;
  /** 앱 주소. 새 공급자의 콜백 주소는 이것과 적은 공급자 ID 로 만든다. */
  appUrl?: string | null;
}) {
  const [answer, action, pending] = useActionState(
    useApiAction<ProviderFormState>({
      id: mode === "create" ? "admin.oauth.create" : "admin.oauth.update",
      args: [],
    }),
    INITIAL,
  );
  // The browser hands a number it cannot read (「-」, 「1e」) over as an empty one, which the API saves as 0.
  const { state, onSubmit: check } = useBrowserRefusal(answer, (field): Record<string, string> =>
    field("sortOrder")?.validity.badInput ? { sortOrder: "정렬 순서는 정수여야 합니다." } : {},
  );
  const isEdit = mode === "edit";
  const [clientSecret, setClientSecret] = useState("");
  const keepSecret = isEdit && clientSecret === "";
  const [values, setValues] = useState({
    id: defaults?.id ?? "",
    name: defaults?.name ?? "",
    issuer: defaults?.issuer ?? "",
    clientId: defaults?.clientId ?? "",
    scope: defaults?.scope ?? "openid email profile",
    sortOrder: String(defaults?.sortOrder ?? 0),
    enabled: String(defaults?.enabled ?? true),
  });
  function change(key: keyof typeof values, value: string) {
    setValues((previous) => ({ ...previous, [key]: value }));
  }

  const stops = isEdit && defaults?.enabled === true && values.enabled !== "true";
  const { form, question } = useStopQuestion(defaults?.name ?? "", stops && linkedUsers > 0, pending, action, check);

  const newId = values.id.trim();
  const callback = isEdit
    ? callbackUrl
    : PROVIDER_ID.test(newId)
      ? `${(appUrl ?? "").replace(/\/+$/, "")}/api/auth/callback/${newId}`
      : undefined;

  return (
    <>
      <form {...form} className={resourceStyles.form} noValidate>
        <FormErrors
          errors={state.fieldErrors}
          targets={{
            id: "provider-id",
            name: "provider-name",
            issuer: "provider-issuer",
            clientId: "provider-client-id",
            clientSecret: "provider-client-secret",
            sortOrder: "provider-sort",
          }}
        />
        <FormStack>
          <Card
            id="admin-provider"
            title="공급자"
            actions={
              <Switch
                checked={values.enabled === "true"}
                onCheckedChange={(checked) => change("enabled", String(checked))}
                label="사용 여부"
                visibleLabel="사용"
              />
            }
            errorCount={
              Object.values(state.fieldErrors ?? {}).filter(Boolean).length
            }
          >
            <div className={adminStyles.body}>
              {isEdit ? (
                <input type="hidden" name="id" value={defaults?.id ?? ""} />
              ) : null}
              <input type="hidden" name="enabled" value={values.enabled} />
              {keepSecret && <input type="hidden" name="clientSecret" value={KEEP_SECRET} />}

              <div className={formFieldsClassName()}>
                <Field
                  label="공급자 ID"
                  htmlFor="provider-id"
                  hint={isEdit ? undefined : "영소문자·숫자·하이픈. 나중에 바꿀 수 없습니다."}
                  error={state.fieldErrors?.id}
                >
                  {isEdit ? (
                    <TextInput value={defaults?.id ?? ""} readOnly />
                  ) : (
                    <TextInput
                      name="id"
                      value={values.id}
                      onChange={(event) => change("id", event.target.value)}
                      placeholder="google"
                      autoComplete="off"
                      required
                    />
                  )}
                </Field>

                <Field
                  label="표시 이름"
                  htmlFor="provider-name"
                  error={state.fieldErrors?.name}
                >
                  <TextInput
                    name="name"
                    value={values.name}
                    onChange={(event) => change("name", event.target.value)}
                    placeholder="Google"
                    required
                  />
                </Field>

                <Field
                  label="로그인 서버 주소 (issuer)"
                  htmlFor="provider-issuer"
                  hint="https만 됩니다."
                  error={state.fieldErrors?.issuer}
                  wide
                >
                  <TextInput
                    name="issuer"
                    value={values.issuer}
                    onChange={(event) => change("issuer", event.target.value)}
                    placeholder="https://accounts.google.com"
                    required
                  />
                </Field>

                <Field
                  label="클라이언트 ID"
                  htmlFor="provider-client-id"
                  error={state.fieldErrors?.clientId}
                >
                  <TextInput
                    name="clientId"
                    value={values.clientId}
                    onChange={(event) => change("clientId", event.target.value)}
                    autoComplete="off"
                    required
                  />
                </Field>

                <Field
                  label="클라이언트 비밀키"
                  htmlFor="provider-client-secret"
                  hint={isEdit ? "저장된 비밀키가 있습니다. 바꿀 때만 입력하세요." : undefined}
                  error={state.fieldErrors?.clientSecret}
                >
                  <TextInput
                    name={keepSecret ? undefined : "clientSecret"}
                    type="password"
                    value={clientSecret}
                    onChange={(event) => setClientSecret(event.target.value)}
                    autoComplete="new-password"
                  />
                </Field>

                <Field
                  label="scope"
                  htmlFor="provider-scope"
                >
                  <TextInput
                    name="scope"
                    value={values.scope}
                    onChange={(event) => change("scope", event.target.value)}
                    autoComplete="off"
                  />
                </Field>

                <Field
                  label="정렬 순서"
                  htmlFor="provider-sort"
                  error={state.fieldErrors?.sortOrder}
                >
                  <TextInput
                    name="sortOrder"
                    type="number"
                    value={values.sortOrder}
                    onChange={(event) => change("sortOrder", event.target.value)}
                  />
                </Field>

                {callback ? (
                  <div data-wide>
                    <CodePane
                      title="공급자 쪽에 등록할 콜백 주소"
                      code={callback}
                    />
                  </div>
                ) : null}
              </div>

              {formError(state) ? (
                <Banner tone="error" role="alert" title={state.error} data-wide />
              ) : null}
            </div>
          </Card>
          <FormBar>
            <Link
              href={defaults?.id ? `/admin/oauth/${defaults.id}` : "/admin/oauth"}
              className={buttonClassName({ variant: "secondary" })}
            >
              취소
            </Link>
            <Button type="submit" pending={pending} pendingLabel="저장 중…">
              저장
            </Button>
          </FormBar>
        </FormStack>
      </form>
      {question}
    </>
  );
}
