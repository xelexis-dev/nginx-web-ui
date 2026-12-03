"use client";

import { Time } from "@/components/time/time";
import {
  PageHeader,
  Icon,
  linkClassName,
  Banner,
  Surface,
  StatusBadge,
  type Tone,
  Facts,
  Button,
  buttonClassName,
  ConfirmDialog,
} from "@repo/ui";

import { startTransition, useActionState, useEffect, useRef, useState } from "react";
import Link from "next/link";
import type { RevokeTokenState } from "./form-types";
import { useApiAction, type FormAction } from "@/lib/use-api-action";
import {
  SCOPE_LABELS,
  STATUS_LABELS,
  type TokenRowView,
  type TokenStatus,
} from "./tokens";
import styles from "./tokens.module.css";
import layout from "@/components/page-layout.module.css";
import resourceStyles from "@/components/resource-layout.module.css";

const INITIAL: RevokeTokenState = { ok: false };

/** `token-list.tsx` 와 같은 표. CSS 모듈 값이라 `string | undefined` 다. */
const BADGE_TONE: Record<TokenStatus, Tone> = {
  active: "success",
  expired: "warning",
  revoked: "error",
};

export interface TokenDetailProps {
  /** 시각은 ISO 문자열이다. `<Time>` 이 루트 레이아웃이 내려준 설치 시간대로 그리므로 서버와 브라우저가 같은 글자를 낸다. */
  view: TokenRowView;
  /** 목록 경로. Task 6 은 `/admin/tokens` 를 넘긴다. */
  basePath: string;
  revoke: FormAction<RevokeTokenState>;
}

/**
 * 토큰 상세 + 해지.
 *
 * ⚠ **평문은 여기에 없다.** 다시 가져올 방법도 없다 — 저장되는 것은 해시와 뒤
 * 4자뿐이라(`access-token-service.ts`), 이 화면이 가진 것은 `masked` 가 전부다.
 * 「다시 보기」 같은 것을 나중에 붙이지 마라: 붙일 수 있는 값이 없다.
 */
export function TokenDetail({ view, basePath, revoke }: TokenDetailProps) {
  const [state, formAction, pending] = useActionState(
    useApiAction(revoke),
    INITIAL,
  );
  const formRef = useRef<HTMLFormElement>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  useEffect(() => { if (state !== INITIAL) setConfirmOpen(false); }, [state]);

  const server = basePath === "/admin/tokens";
  const actions = server || !view.revoked ? (
    <div className={resourceStyles.detailActions}>
      <div className={resourceStyles.actionRow}>
        {server ? (
          <Link href="/admin/security" className={buttonClassName({ variant: "secondary" })}>
            연결된 게이트웨이
            <Icon name="arrowRight" size={14} />
          </Link>
        ) : null}
        {/*
         * 해지된 행에는 해지 버튼이 **없다** — 다시 누르면 처음 끊은 시각이 덮이는
         * 것이 아니라 아무 일도 일어나지 않는데(`revokeToken` 의 `isNull` 조건),
         * 사용자에게는 「눌렀는데 실패했다」로 보인다.
         *
         * 판정은 `revoked` **불리언**이다. `revokedAt` 문자열("해지되지 않음")로
         * 되물으면 그 문구를 고치는 날 버튼이 조용히 사라지거나 되살아난다.
         */}
        {view.revoked ? null : (
          <>
            <form
              action={formAction}
              ref={formRef}
              onSubmit={(event) => {
                event.preventDefault();
                setConfirmOpen(true);
              }}
            >
              <input type="hidden" name="id" value={view.id} />
              {/*
               * ⚠ **`kind` 도 `ownerUserId` 도 폼에 없다.** 해지 범위는 세션이 만든다
               * (`token-actor.ts`) — 여기 hidden field 하나가 UPDATE 의 WHERE 를
               * 넓혀 남의 토큰이나 서버 토큰을 끊는 수단이 된다.
               */}
              <Button type="submit" variant="dangerOutline" disabled={pending}>
                토큰 해지
              </Button>
            </form>
            <ConfirmDialog
              open={confirmOpen}
              onClose={() => setConfirmOpen(false)}
              title="토큰 해지"
              description={server
                ? "이 토큰으로 연결한 게이트웨이의 접근도 함께 해지되며 되돌릴 수 없습니다."
                : "해지하면 되돌릴 수 없습니다."}
              target={`${view.name} · ${view.masked}`}
              confirmLabel="토큰 해지"
              pendingLabel="해지하는 중..."
              pending={pending}
              onConfirm={() => {
                const form = formRef.current;
                if (form && !pending) startTransition(() => formAction(new FormData(form)));
              }}
            />
          </>
        )}
      </div>
      {state.error ? (
        <Banner tone="error" role="alert" title="해지하지 못했습니다">
          {state.error}
        </Banner>
      ) : null}
    </div>
  ) : undefined;
  return (
    <section className={layout.page}>
      <PageHeader
        title={view.name}
        status={
          <StatusBadge tone={BADGE_TONE[view.status]}>
            {STATUS_LABELS[view.status]}
          </StatusBadge>
        }
        actions={actions}
        eyebrow={
          <Link href={basePath} className={linkClassName({ variant: "back" })}>
            <Icon name="arrowLeft" size={14} />
            {server ? "서버 토큰 목록" : "액세스 토큰 목록"}
          </Link>
        }
      />
      <Surface as="div">
        <Facts
          items={[
            { term: <>이름</>, value: <>{view.name}</> },
            { term: <>토큰</>, value: <>{view.masked}</> },
            {
              term: <>상태</>,
              value: (
                <>
                  <StatusBadge tone={BADGE_TONE[view.status]} size="sm">
                    {STATUS_LABELS[view.status]}
                  </StatusBadge>
                </>
              ),
            },
            {
              term: <>권한</>,
              value: (
                <>
                  <ul className={styles.scopeTags}>
                    {view.scopes.map((scope) => (
                      <li key={scope}>
                        <StatusBadge
                          tone="neutral"
                          size="sm"
                          variant="outline"
                          dot={false}
                        >
                          {scope}
                          {SCOPE_LABELS[scope as keyof typeof SCOPE_LABELS]
                            ? ` (${SCOPE_LABELS[scope as keyof typeof SCOPE_LABELS]})`
                            : ""}
                        </StatusBadge>
                      </li>
                    ))}
                  </ul>
                </>
              ),
            },
            { term: <>만든 날</>, value: <Time value={view.createdAt} precision="minutes" /> },
            { term: <>마지막 사용</>, value: view.lastUsedAt ? <Time value={view.lastUsedAt} precision="minutes" /> : "사용한 적 없음" },
            { term: <>만료</>, value: view.expiresAt ? <Time value={view.expiresAt} precision="minutes" /> : "무기한" },
            { term: <>해지</>, value: view.revokedAt ? <Time value={view.revokedAt} precision="minutes" /> : "해지되지 않음" },
          ]}
        />
      </Surface>
    </section>
  );
}
