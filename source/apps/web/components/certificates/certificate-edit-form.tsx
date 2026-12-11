"use client";

import {
  buttonClassName,
  linkClassName,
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
import { Button } from "@repo/ui";
// 로컬·노드가 같은 폼을 쓰므로 §9 카드가 이 폼 안에 있어야 한다 —
// `components/upstreams/upstream-form.tsx` 헤더와 같은 판단.
import { NodeErrorCard } from "@/components/node-error";
import type { NodeActionState, NodeFormAction } from "@/lib/node-action-state";
import { useApiAction } from "@/lib/use-api-action";
// 라우트 그룹의 시트를 그대로 들여온다 — 이유는 `certificate-list.tsx` 헤더.
import {
  targetLabel,
  type OperationsTarget,
} from "@repo/presentation/operations-target";
import styles from "@/app/(app)/certificates/certificates.module.css";

const INITIAL: NodeActionState = { ok: false };
const ERROR_FIELDS: Record<string, string> = {
  alias: "cert-alias",
  domains: "cert-domains",
  email: "cert-email",
  dnsToken: "cert-dns-token",
};

/** Rust certificate API marker for preserving the stored DNS provider token. */
const KEEP_DNS_TOKEN = "__keep__";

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
  hasStoredToken: boolean;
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
  // Stored credentials are never returned; clear each submitted replacement after the request.
  const [dnsToken, setDnsToken] = useState("");
  const submit = useApiAction<NodeActionState>(action);
  const [state, formAction, pending] = useActionState(
    async (previous: NodeActionState, form: FormData) => {
      try {
        return await submit(previous, form);
      } finally {
        setDnsToken("");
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

  return (
    <form action={formAction} className={styles.form}>
      {/* 노드 액션이 낸 「닿지 못함」·「버전 불일치」 등은 한 줄이 아니라 §9
            카드다. 로컬 액션은 `nodeError` 를 채우지 않으므로 동작이 그대로다. */}
      {state.nodeError ? (
        <NodeErrorCard {...state.nodeError} />
      ) : state.error || Object.keys(state.fieldErrors ?? {}).length > 0 ? (
        <Banner tone="error" role="alert" title={state.error}>
          {Object.entries(state.fieldErrors ?? {}).map(([name, message]) => (
            <div key={name}>
              <a
                className={linkClassName()}
                href={`#${ERROR_FIELDS[name] ?? "certificate-settings-heading"}`}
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
            >
              <SegmentedControl
                label="검증 방식"
                value={challengeType}
                onChange={setChallengeType}
                options={[
                  { value: "http-01", label: "HTTP-01 (자동)" },
                  { value: "dns-01", label: "DNS-01 (TXT)" },
                ]}
              />
            </fieldset>
            {challengeType === "dns-01" ? (
              <FieldGroup
                id="cert-dns-provider"
                legend="TXT 자동 등록"
                wide
              >
                <SegmentedControl
                  label="TXT 자동 등록"
                  value={dnsProvider}
                  onChange={setDnsProvider}
                  options={[
                    { value: "", label: "직접 입력" },
                    { value: "cloudflare", label: "Cloudflare (자동)" },
                  ]}
                />
              </FieldGroup>
            ) : null}
            {challengeType === "dns-01" && dnsProvider === "cloudflare" ? (
              <Field
                label="Cloudflare API 토큰"
                htmlFor="cert-dns-token"
                hint="필요한 권한: Zone:DNS:Edit, Zone:Zone:Read"
                wide
              >
                <TextInput
                  type="password"
                  value={dnsToken}
                  onChange={(e) => setDnsToken(e.target.value)}
                  autoComplete="new-password"
                  placeholder={
                    hasStoredToken
                      ? "저장됨 — 바꿀 때만 입력"
                      : "토큰을 입력하세요"
                  }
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
                ![
                  "challengeType",
                  "dnsProvider",
                  "dnsToken",
                  "staging",
                ].includes(name),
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
            <input
              type="hidden"
              name="dnsToken"
              value={dnsToken || (hasStoredToken ? KEEP_DNS_TOKEN : "")}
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
          </div>
        </Card>
        <Card
          id="certificate-target"
          title="발급 대상"
          errorCount={
            Object.entries(state.fieldErrors ?? {}).filter(
              ([name, message]) => message && name === "staging",
            ).length
          }
        >
          <fieldset
            id="cert-staging"
            className={styles.verificationChoice}
            aria-labelledby="certificate-target-heading"
          >
            <SegmentedControl
              label="발급 대상"
              value={staging}
              onChange={setStaging}
              options={[
                { value: false, label: "운영 (Let's Encrypt)" },
                { value: true, label: "스테이징 (테스트)" },
              ]}
            />
          </fieldset>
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
        <Button type="submit" pending={pending} pendingLabel="저장 중…">
          저장
        </Button>
      </FormBar>
    </form>
  );
}
