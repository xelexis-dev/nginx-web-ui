"use client";

import { focusFormErrorLink, orderedErrors } from "@/components/form-errors";
import summary from "@/components/form-errors.module.css";
import { KEEP_DNS_TOKEN, useBrowserRefusal, wrongDnsToken, wrongEmail } from "@/lib/form-refusal";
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
// 로컬·노드가 같은 폼을 쓰므로 §9 카드가 이 폼 안에 있어야 한다 —
// `components/upstreams/upstream-form.tsx` 헤더와 같은 판단.
import { NO_ANSWER, NodeErrorCard } from "@/components/node-error";
import type { NodeActionState, NodeFormAction } from "@/lib/node-action-state";
import { useApiAction } from "@/lib/use-api-action";
// 라우트 그룹의 시트를 그대로 들여온다 — 이유는 `certificate-list.tsx` 헤더.
import {
  targetLabel,
  type OperationsTarget,
} from "@repo/presentation/operations-target";
import styles from "@/app/(app)/certificates/certificates.module.css";

const INITIAL: NodeActionState = { ok: false };

/** Rust certificate API alias limit, mirrored for the input length hint. */
const MAX_ALIAS_LENGTH = 100;

export interface CertificateEditFormProps {
  info?: ReactNode;
  /**
   * 로컬 액션도 노드 액션도 그대로 들어간다 — **`ActionState` 로 되돌리지
   * 마라**(`NodeFormAction` 문서). 되돌리면 노드가 죽어도 §9 카드가 안 나온다.
   */
  action: NodeFormAction;
  id: string;
  /** 「취소」가 갈 곳 — 이 인증서의 상세(로컬/노드). */
  cancelHref: string;
  target?: OperationsTarget;
  defaults: {
    domains: string[];
    /**
     * 저장된 별칭. 없으면 `""`. **이 값은 그대로 다시 제출된다** — 빈 값을 넣으면
     * 저장하는 순간 「제거」로 실려 별칭이 지워지므로, 저장된 것을 그대로 넣어야
     * 무변경 저장이 무변경이다(`email` 과 같은 이유).
     */
    alias: string;
    /**
     * **저장돼 있던 ACME 연락 주소를 넣어라.** 이 값은 그대로 제출되고,
     * `getOrCreateAccount` 는 이메일이 다르면 그 대상의 계정 연락처를
     * **갱신한다** — 다른 주소를 기본값으로 넣으면 **아무것도 안 바꾸고 저장만
     * 해도** 그 대상의 모든 인증서 안내가 그 주소로 넘어간다(화면에 표시 없음).
     * 저장된 주소가 없을 때만 다른 것으로 물러난다(로컬·노드 두 화면 다 그렇다).
     */
    email: string;
    staging: boolean;
    challengeType: "http-01" | "dns-01";
    /** "" = 사람이 TXT 를 넣는 기존 흐름. */
    dnsProvider: "" | "cloudflare";
  };
  /** issued 인증서를 고치는 중인지 — 살아 있는 인증서라 안내 문구가 달라진다. */
  /** 이 인증서에 Cloudflare 토큰이 저장돼 있는지 — 원문은 내려보내지 않는다. */
  /** 오래된 노드는 이 값을 안 보낼 수 있다. 그때는 `undefined` 로 두고 「있으면」이라고 말한다. */
  hasStoredToken?: boolean;
}

/**
 * 인증서 설정 수정 폼. 로컬(`(app)/certificates/[id]/edit`)과 노드
 * (`(node)/nodes/[id]/certificates/[cid]/edit`)가 같은 것을 렌더한다 — 다른
 * 것은 넘기는 액션과 `defaults.email` 의 **출처**뿐이다(순서는 같다: 저장된
 * 주소 → 없으면 지금 로그인한 사람. `defaults.email` 문서 참고).
 *
 * 저장은 설정만 바꾸고 발급을 시작하지 않는다. 살아 있는 인증서의 status를 건드리면
 * 다음 apply에서 연결된 서버의 TLS가 내려가기 때문이다(actions.ts updateCertificate
 * 주석 참조).
 */
export function CertificateEditForm({
  info,
  action,
  id,
  cancelHref,
  target,
  defaults,
  hasStoredToken,
}: CertificateEditFormProps) {
  // Stored credentials are never returned; a submitted replacement is cleared once it is saved or refused itself.
  const [dnsToken, setDnsToken] = useState("");
  // The last refusal of a token, until a save. Later answers judge other fields and do not repeat it.
  const [tokenRefusal, setTokenRefusal] = useState<string>();
  // A typed token is gone or unproven: it was dropped with its way, or it went out and no save is proven since. An empty
  // field no longer stands for the stored one then.
  const [tokenDue, setTokenDue] = useState(false);
  // Saved: the next screen is on its way. Until it is here a second press would save, or start, once more.
  const [leaving, setLeaving] = useState(false);
  const submit = useApiAction<NodeActionState>(action);
  const [answer, formAction, pending] = useActionState(
    async (previous: NodeActionState, form: FormData) => {
      const sent = Boolean(form.get("dnsToken"));
      let saved = false;
      let keepToken = false;
      // Only the token's own field holds what was typed; left blank, it stands for the stored one.
      if (hasStoredToken && !form.get("dnsToken")) form.set("dnsToken", KEEP_DNS_TOKEN);
      try {
        const next = await submit(previous, form);
        saved = next === previous || next.ok;
        if (saved) {
          setTokenRefusal(undefined);
          setLeaving(true);
        } else if (next.fieldErrors?.dnsToken) setTokenRefusal(next.fieldErrors.dnsToken);
        else {
          // Any other refusal keeps it, also a lost answer that leaves open whether it was saved: a second press then
          // sends the same token again.
          keepToken = true;
        }
        return next;
      } finally {
        if (!keepToken) setDnsToken("");
        if (saved || sent) setTokenDue(!saved);
      }
    },
    INITIAL,
  );
  const [alias, setAlias] = useState(defaults.alias);
  const [email, setEmail] = useState(defaults.email);
  const [domains, setDomains] = useState(defaults.domains.join("\n"));
  const [staging, setStaging] = useState(defaults.staging);
  const [challengeType, setChallengeType] = useState<"http-01" | "dns-01">(
    defaults.challengeType,
  );
  const [dnsProvider, setDnsProvider] = useState<"" | "cloudflare">(
    defaults.dnsProvider,
  );
  // Another way needs no token: what was typed goes at once. Back on the token's way it has to be typed again, or the
  // stored one would be kept and reported as a save.
  function dropToken() {
    if (dnsToken) setTokenDue(true);
    setDnsToken("");
  }
  function chooseChallenge(next: typeof challengeType) {
    if (next !== challengeType) dropToken();
    setChallengeType(next);
  }
  function chooseProvider(next: typeof dnsProvider) {
    if (next !== dnsProvider) dropToken();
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
    ...(tokenShown ? wrongDnsToken(field("dnsToken")?.value ?? "", tokenDue) : {}),
  }));
  // No request left: what the last answer said about the node, or left open, still holds: its card stays above the list.
  const stopped = latest !== answer;
  const card = answer.nodeError ?? (answer.timedOut ? NO_ANSWER : undefined);
  // Only the token's own way keeps a stored one. An answer without the flag may still have one where it was in use.
  const tokenLoss = hasStoredToken === true
    ? "저장하면 이 인증서에 저장된 Cloudflare 토큰이 삭제됩니다."
    : hasStoredToken !== false && defaults.challengeType === "dns-01" && defaults.dnsProvider === "cloudflare"
      ? "이 인증서에 저장된 Cloudflare 토큰이 있으면 저장할 때 삭제됩니다."
      : undefined;
  const lossWarning = tokenLoss && !tokenShown ? (
    <p id="cert-token-loss" className={styles.fieldWarning}>
      <Icon name="alert" size={14} />
      {tokenLoss}
    </p>
  ) : undefined;
  // A refused token stays named while its field is shown and empty, whatever the API says next. The stop's own words go
  // first, and they go away with the field: without it the next press is sent.
  const { dnsToken: named, ...otherErrors } = latest.fieldErrors ?? {};
  const tokenError = !tokenShown && stopped ? undefined : named ?? (tokenShown && !dnsToken ? tokenRefusal : undefined);
  const state: NodeActionState = {
    ...latest,
    error: stopped && tokenError ? "입력값이 올바르지 않습니다." : latest.error,
    fieldErrors: tokenError ? { ...otherErrors, dnsToken: tokenError } : otherErrors,
  };

  return (
    <form action={formAction} onSubmit={onSubmit} className={styles.form} noValidate>
      {/* 노드 액션이 낸 「닿지 못함」·「버전 불일치」 등은 한 줄이 아니라 §9
            카드다. 로컬 액션은 `nodeError` 를 채우지 않고, 답을 못 받았을 때만 같은 카드를 쓴다. */}
      {card ? (
        <NodeErrorCard
          {...card}
          domainFailureTitle={null}
          saveResult={{
            body: answer.nodeError || target?.kind === "node"
              ? "노드의 인증서 설정이 이미 바뀌었을 수 있습니다. 다시 저장하기 전에 인증서 상세를 확인하세요."
              : "인증서 설정이 이미 바뀌었을 수 있습니다. 다시 저장하기 전에 인증서 상세를 확인하세요.",
            link: cancelHref,
            linkLabel: "인증서 상세",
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
              aria-describedby={
                [
                  lossWarning && challengeType === "http-01" && "cert-token-loss",
                  state.fieldErrors?.challengeType && "cert-challenge-error",
                ].filter(Boolean).join(" ") || undefined
              }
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
              {challengeType === "http-01" ? lossWarning : null}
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
                hint={lossWarning}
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
                hint={`${hasStoredToken && !tokenDue ? "저장된 토큰이 있습니다. 바꿀 때만 입력하세요. " : ""}필요한 권한: Zone:DNS:Edit, Zone:Zone:Read`}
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
            <input type="hidden" name="id" value={id} />
            <input type="hidden" name="staging" value={String(staging)} />
            <input type="hidden" name="challengeType" value={challengeType} />
            {/* HTTP-01 로 바꾸면 자동화 값은 의미가 없다 — 서버도 무시하지만 폼에서도 비운다. */}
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
                type="text"
                value={alias}
                onChange={(event) => setAlias(event.target.value)}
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
                onChange={(e) => setDomains(e.target.value)}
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
        <Button type="submit" pending={pending || leaving} pendingLabel="저장 중…">
          저장
        </Button>
      </FormBar>
    </form>
  );
}
