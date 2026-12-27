"use client";

import { focusFormErrorLink, orderedErrors } from "@/components/form-errors";
import summary from "@/components/form-errors.module.css";
import { refusedElsewhere, useBrowserRefusal, wrongDnsToken, wrongEmail } from "@/lib/form-refusal";
import {
  buttonClassName,
  SegmentedControl,
  TextArea,
  TextInput,
  Field,
  FieldGroup,
  Banner,
  Card,
  formFieldsClassName,
  FormBar,
  FormStack,
} from "@repo/ui";

import { useActionState, useState, type ReactNode } from "react";
import Link from "next/link";
import { Button, Icon } from "@repo/ui";
// 이 폼이 `NodeErrorCard` 를 들여오는 것은 **의도한 것이다** — 로컬·노드가 같은
// 컴포넌트를 쓰는 것이 이 계획의 방식이라, 노드 액션이 넘어올 자리를 로컬 화면이
// 그리는 폼도 그대로 갖고 있어야 한다(`components/upstreams/upstream-form.tsx`
// 헤더와 같은 판단). 그 카드는 클라이언트용이라 `node:tls` 사슬을 끌고 오지 않는다.
import { NO_ANSWER, NodeErrorCard } from "@/components/node-error";
import type { NodeActionState, NodeFormAction } from "@/lib/node-action-state";
import { useApiAction } from "@/lib/use-api-action";
// 라우트 그룹의 시트를 그대로 들여온다 — 왜 복사하지 않는지는
// `certificate-list.tsx` 헤더.
import {
  targetLabel,
  type OperationsTarget,
} from "@repo/presentation/operations-target";
import styles from "@/app/(app)/certificates/certificates.module.css";

const INITIAL: NodeActionState = { ok: false };

/** Rust certificate API alias limit, mirrored for the input length hint. */
const MAX_ALIAS_LENGTH = 100;

/**
 * 발급 요청 폼: 별칭(선택) + 도메인(한 줄에 하나) + ACME 계정 이메일 + 운영/스테이징 토글.
 * 제출하면 백그라운드 발급이 시작되고 상세 페이지로 이동한다(상세가 폴링).
 *
 * **로컬(`(app)/certificates/new`)과 노드(`(node)/nodes/[id]/certificates/new`)가
 * 같은 것을 렌더한다.** 다른 것은 넘기는 액션과 `defaultEmail` 의 출처뿐이다.
 */
export function CertificateForm({
  info,
  action,
  defaultEmail,
  cancelHref,
  target,
}: {
  info?: ReactNode;
  /**
   * 로컬 액션도 노드 액션도 그대로 들어간다 — `NodeFormAction` 이 기존
   * `ActionState` 액션의 상위 계약이다(그 타입의 문서). **`ActionState` 로
   * 되돌리지 마라**: 컴파일은 통과하는데 아래 `state.nodeError` 가 타입에서
   * 사라져 §9 카드가 영영 안 그려진다.
   */
  action: NodeFormAction;
  /**
   * 연락 이메일 기본값. **로컬과 노드가 다른 값을 넘긴다** — 그 이유는 노드
   * 발급 화면(`(node)/nodes/[id]/certificates/new/page.tsx`) 헤더에 있다.
   *
   * **이 값은 그 대상의 ACME 계정 연락처가 된다** — `getOrCreateAccount` 가
   * 이메일이 다르면 갱신하기 때문이다. 그래서 「어느 주소를 1순위로 넣을지」는
   * 화면이 정한다: 발급은 「지금 지시하는 사람」, **수정은 「이미 저장돼 있던
   * 주소」**(`CertificateEditFormProps.defaults.email`).
   */
  defaultEmail: string;
  /** 「취소」가 갈 곳 — 로컬/노드의 인증서 목록. */
  cancelHref: string;
  target?: OperationsTarget;
}) {
  const [dnsToken, setDnsToken] = useState("");
  // A typed token went out and no save is proven since; the answer left it in its field, or the form emptied it.
  const [sentToken, setSentToken] = useState<"kept" | "emptied">();
  // Saved: the next screen is on its way. Until it is here a second press would save, or start, once more.
  const [leaving, setLeaving] = useState(false);
  const submit = useApiAction<NodeActionState>(action);
  const [answer, formAction, pending] = useActionState(
    async (previous: NodeActionState, form: FormData) => {
      const sent = Boolean(form.get("dnsToken"));
      let saved = false;
      let keepToken = false;
      try {
        const next = await submit(previous, form);
        saved = next === previous || next.ok;
        if (saved) setLeaving(true);
        keepToken = refusedElsewhere(previous, next, ["dnsToken"]);
        return next;
      } finally {
        if (!keepToken) setDnsToken("");
        if (saved) setSentToken(undefined);
        else if (sent) setSentToken(keepToken ? "kept" : "emptied");
      }
    },
    INITIAL,
  );
  const [alias, setAlias] = useState("");
  const [domains, setDomains] = useState("");
  const [email, setEmail] = useState(defaultEmail);
  const [staging, setStaging] = useState(false);
  const [challengeType, setChallengeType] = useState<"http-01" | "dns-01">(
    "http-01",
  );
  const [dnsProvider, setDnsProvider] = useState<"" | "cloudflare">("");
  // Another way needs no token: what was typed goes at once.
  function chooseChallenge(next: typeof challengeType) {
    if (next !== challengeType) setDnsToken("");
    setChallengeType(next);
  }
  function chooseProvider(next: typeof dnsProvider) {
    if (next !== dnsProvider) setDnsToken("");
    setDnsProvider(next);
  }
  const tokenShown = challengeType === "dns-01" && dnsProvider === "cloudflare";
  // In the order of the screen. Another way may be picked after a refusal: a field that is gone leaves its link to
  // the choice of the way.
  const errorFields: Record<string, string> = {
    challengeType: "cert-challenge",
    dnsProvider: challengeType === "http-01" ? "cert-challenge" : "cert-dns-provider",
    dnsToken: tokenShown ? "cert-dns-token" : "cert-challenge",
    alias: "cert-alias",
    domains: "cert-domains",
    email: "cert-email",
  };
  const { state: latest, onSubmit } = useBrowserRefusal(answer, (field) => ({
    ...wrongEmail(field, "올바른 이메일을 입력하세요."),
    ...(tokenShown ? wrongDnsToken(field("dnsToken")?.value ?? "", Boolean(sentToken)) : {}),
  }));
  // No request left: what the last answer said about the node, or left open, still holds: its card stays above the list.
  const stopped = latest !== answer;
  const card = answer.nodeError ?? (answer.timedOut ? NO_ANSWER : undefined);
  // The stop's words about the token go away with its field: without it the next press is sent.
  const { dnsToken: tokenError, ...otherErrors } = latest.fieldErrors ?? {};
  const state: NodeActionState = !stopped ? latest : tokenShown && tokenError
    ? { ...latest, error: "입력값이 올바르지 않습니다." }
    : { ...latest, fieldErrors: otherErrors };

  return (
    <form action={formAction} onSubmit={onSubmit} className={styles.form} noValidate>
      {/* 노드 액션이 낸 「닿지 못함」·「버전 불일치」 등은 한 줄 빨간 글씨가 아니라
            §9 카드다. 로컬 액션은 `nodeError` 를 채우는 일이 없어 아래 한 줄로
            그대로 떨어지고, 답을 못 받았을 때만 같은 카드를 쓴다. */}
      {card ? (
        <NodeErrorCard
          {...card}
          domainFailureTitle={null}
          saveResult={{
            title: "발급 시작 결과를 확인할 수 없습니다",
            body: answer.nodeError || target?.kind === "node"
              ? "노드에 인증서가 이미 만들어졌을 수 있습니다. 다시 시작하기 전에 노드의 인증서 목록을 확인하세요."
              : "인증서가 이미 만들어졌을 수 있습니다. 다시 시작하기 전에 인증서 목록을 확인하세요.",
            link: cancelHref,
            linkLabel: "인증서 목록",
          }}
        />
      ) : null}
      {(stopped || !card) && (state.error || Object.keys(state.fieldErrors ?? {}).length > 0) ? (
        // The token's refusal comes as the message and as its field's error: it is listed once, as the link.
        <Banner
          tone="error"
          role="alert"
          title={Object.values(state.fieldErrors ?? {}).some((message) => message === state.error) ? undefined : state.error}
        >
          {orderedErrors(state.fieldErrors, errorFields).map(([name, message]) => (
            // The mark takes the focus here and not to the node's card above.
            <div key={name} data-form-error-summary>
              <a
                className={summary.errorLink}
                href={`#${errorFields[name] ?? "certificate-settings-heading"}`} onClick={(event) => focusFormErrorLink(event, name, errorFields[name])}
              >
                {message}
              </a>
            </div>
          ))}
        </Banner>
      ) : null}

      <FormStack>
        {info ? <Banner tone="info" title={info} /> : null}
        <Card
          id="certificate-verification"
          title="도메인 소유권 검증 방식"
          errorCount={
            Object.entries(state.fieldErrors ?? {}).filter(
              ([name, message]) =>
                message &&
                ["challengeType", "dnsProvider", "dnsToken"].includes(name),
            ).length
          }
        >
          <div className={formFieldsClassName({ columns: 2 })}>
            <fieldset
              id="cert-challenge"
              className={styles.verificationChoice}
              data-wide
              aria-labelledby="certificate-verification-heading"
              aria-describedby={state.fieldErrors?.challengeType ? "cert-challenge-error" : undefined}
            >
              <SegmentedControl
                label="검증 방식"
                value={challengeType}
                onChange={chooseChallenge}
                options={[
                  { value: "http-01", label: "HTTP-01 (자동)" },
                  { value: "dns-01", label: "DNS-01 (TXT)" },
                ]}
              />
              {state.fieldErrors?.challengeType ? (
                <p id="cert-challenge-error" className={styles.fieldError}>
                  <Icon name="circleAlert" size={14} />
                  {state.fieldErrors.challengeType}
                </p>
              ) : null}
            </fieldset>
            {challengeType === "dns-01" ? (
              <FieldGroup
                id="cert-dns-provider"
                legend="TXT 자동 등록"
                error={state.fieldErrors?.dnsProvider}
                wide
              >
                <SegmentedControl
                  label="TXT 자동 등록"
                  value={dnsProvider}
                  onChange={chooseProvider}
                  options={[
                    { value: "", label: "직접 입력" },
                    { value: "cloudflare", label: "Cloudflare (자동)" },
                  ]}
                />
              </FieldGroup>
            ) : null}
            {tokenShown ? (
              <Field
                label="Cloudflare API 토큰"
                htmlFor="cert-dns-token"
                hint={
                  <>
                    {sentToken === "emptied" && !dnsToken && !state.fieldErrors?.dnsToken ? (
                      <p className={styles.fieldWarning}>
                        <Icon name="alert" size={14} />
                        입력한 토큰을 지웠습니다. 다시 입력하세요.
                      </p>
                    ) : null}
                    <p>필요한 권한: Zone:DNS:Edit, Zone:Zone:Read</p>
                  </>
                }
                error={state.fieldErrors?.dnsToken}
                wide
              >
                <TextInput
                  name="dnsToken"
                  type="password"
                  value={dnsToken}
                  onChange={(e) => setDnsToken(e.target.value)}
                  autoComplete="new-password"
                />
              </Field>
            ) : null}
          </div>
        </Card>
        <Card
          id="certificate-settings"
          title="인증서"
          errorCount={
            Object.entries(state.fieldErrors ?? {}).filter(
              ([name, message]) =>
                message &&
                !["challengeType", "dnsProvider", "dnsToken"].includes(name),
            ).length
          }
        >
          <div className={formFieldsClassName({ columns: 2 })}>
            <input type="hidden" name="staging" value={String(staging)} />
            <input type="hidden" name="challengeType" value={challengeType} />
            <input
              type="hidden"
              name="dnsProvider"
              value={challengeType === "dns-01" ? dnsProvider : ""}
            />
            <Field
              label="별칭"
              htmlFor="cert-alias"
              optional
              error={state.fieldErrors?.alias}
            >
              <TextInput
                name="alias"
                value={alias}
                onChange={(event) => setAlias(event.target.value)}
                type="text"
                maxLength={MAX_ALIAS_LENGTH}
                autoComplete="off"
                placeholder="운영 API"
              />
            </Field>
            <Field
              label="도메인"
              htmlFor="cert-domains"
              hint="한 줄에 하나"
              error={state.fieldErrors?.domains}
              wide
            >
              <TextArea
                mono
                name="domains"
                value={domains}
                onChange={(event) => setDomains(event.target.value)}
                placeholder={"example.com\nwww.example.com"}
                required
              />
            </Field>
            <Field
              label="연락 이메일 (ACME 계정)"
              htmlFor="cert-email"
              error={state.fieldErrors?.email}
            >
              <TextInput
                name="email"
                type="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                required
              />
            </Field>
            <FieldGroup id="cert-staging" legend="발급 대상">
              <SegmentedControl
                label="발급 대상"
                value={staging}
                onChange={setStaging}
                options={[
                  { value: false, label: "운영 (Let's Encrypt)" },
                  { value: true, label: "스테이징 (테스트)" },
                ]}
              />
            </FieldGroup>
          </div>
        </Card>
      </FormStack>
      <FormBar
        note={
          target?.kind === "node"
            ? `저장 대상: ${targetLabel(target)}`
            : undefined
        }
      >
        <Link
          href={cancelHref}
          className={buttonClassName({ variant: "secondary" })}
        >
          취소
        </Link>
        <Button type="submit" pending={pending || leaving} pendingLabel="발급 시작 중…">
          발급 시작
        </Button>
      </FormBar>
    </form>
  );
}
