import {
  linkClassName,
  Banner,
  EmptyState,
  Facts,
  Icon,
  PageHeader,
  Surface,
  StatusBadge,
  Table,
  Td,
  Th,
  Tr,
} from "@repo/ui";
import type { ReactNode } from "react";
import Link from "next/link";
import { RestoreHoldNotice } from "./restore-hold-notice";
import { holdKind, holdStep, type HoldView } from "./restore-hold-labels";
import { StopRefusalScope } from "./cancel-button";
import { IssuancePoller } from "./issuance-poller";
import { IssueLogPanel } from "./issue-log-panel";
import { Time } from "@/components/time/time";
import {
  afterIssueTitles,
  afterRenewalTitles,
  certificateValidity,
  firstIssueLabels,
  isLiveIssuance,
  renewalLabels,
  replacementLabels,
  replacementRetryTitle,
  statusLabel,
  statusTone,
  type CertificateDetailVM,
} from "./certificate-vm";
import layout from "@/components/page-layout.module.css";
import styles from "@/app/(app)/certificates/certificates.module.css";

/**
 * 인증서 상세 화면의 본문. 로컬(`app/(app)/certificates/[id]/page.tsx`)과
 * 노드(`app/(node)/nodes/[id]/certificates/[cid]/page.tsx`)가 같은 것을 렌더한다.
 *
 * 상태·만료·마지막 시도 + 실패 시 `lastError` 배너(요청사항 — "발급 실패 오류
 * 메세지도 웹에서 보여야 함") + 발급 로그 + 연결 서버 목록. 발급/검증이 도는
 * 동안 `IssuancePoller` 가 2초 간격으로 새로고침한다.
 *
 * **이 파일은 서버 컴포넌트로 남는다**(`"use client"` 없음) — 추출 전 로컬
 * 상세가 RSC 였고, 클라이언트 훅이 필요한 것은 액션 버튼들과 DNS 패널뿐이다.
 * 그 둘은 아래 슬롯으로 내려온다(`components/reverse-proxy/server-detail.tsx` 가
 * 토글·삭제를 prop 으로 받는 것과 같은 갈래).
 *
 * **CSS 는 「가져다 쓰는」 쪽이다** — 이유는 `certificate-list.tsx` 헤더.
 */

export interface CertificateDetailProps {
  data: CertificateDetailVM;
  /** Set while work restored from a backup is held. `review`: the reader is an admin and can clear it. */
  restore?: { holds: HoldView[]; review: boolean };
  /** `/certificates`(로컬) 또는 `/nodes/<id>/certificates`(노드) — 「← 인증서 목록」. */
  basePath: string;
  /**
   * 연결된 서버 행이 갈 곳의 앞부분 — `/reverse-proxy`(로컬) 또는
   * `/nodes/<id>/reverse-proxy`(노드).
   *
   * **`basePath` 에서 파생하지 않는다.** 인증서 경로와 서버 경로는 꼬리가 달라
   * 문자열을 주무르면 노드에서 게이트웨이 자기 서버로 새어나간다 — 그 링크는
   * 열어 보기 전에는 멀쩡해 보인다.
   */
  serverBasePath: string;
  /**
   * 교체(replace) 성공 후 「새 인증서가 커버하지 않는 이름」 경고. 비어 있으면
   * 배너가 없다. 로컬·노드 둘 다 교체 액션이 `?uncovered=` 쿼리로 넘겨 준다.
   */
  uncovered: string[];
  /**
   * DNS-01 TXT 안내 패널이 들어갈 자리. **그릴지 말지는 호출부가 정한다**
   * (`data.dnsOrder?.phase === "awaiting-txt"`) — 패널이 클라이언트 컴포넌트라
   * 어느 서버 액션에 붙는지를 라우트 그룹마다 스스로 정해야 하기 때문이다.
   * 자리(인증서 정보 다음, 연결 서버 앞)는 여기가 정한다.
   */
  dnsPanel: ReactNode;
  /**
   * 쓰기 액션 행(다시 발급 / 지금 갱신 / 중단 / 삭제 / 설정 수정)이 들어갈 자리.
   * 등급이 모자라거나 그 화면에 아직 쓰기 경로가 없으면 `null` 이다.
   *
   * **`dnsPanel` 과 함께 optional 로 두지 않았다** — 빠뜨린 화면이 조용히
   * 읽기 전용이 되는데, 그건 실패했을 때만 드러나는 자리다(`listHref` 를
   * 필수로 만든 것과 같은 계열).
   */
  actions: ReactNode;
  renewLabel?: string;
}

export function CertificateDetail({
  data,
  basePath,
  serverBasePath,
  uncovered,
  dnsPanel,
  actions,
  renewLabel,
  restore,
}: CertificateDetailProps) {
  const heldIssue = restore && data.status !== "issued";
  const live = !restore && isLiveIssuance(data);
  const phase = restore ? null : data.dnsOrder?.phase ?? null;
  // A first issue has no certificate to show beside its stop, so the one badge says it.
  const stopping = !restore && data.status !== "issued" && data.renewalPhase === "stopping";
  // A failed first issue keeps its status beside its cleanup.
  const renewal = restore || stopping || (data.status !== "issued" && data.status !== "failed") ? undefined : data.renewalPhase;
  const account = data.source === "acme" ? data.acmeAccount : null;
  const manualRenewalStopped = data.dnsCheckStopped && data.status === "issued";
  const now = Date.now();
  const validity = certificateValidity(data, now);
  const expired = validity?.state === "ended";
  const statusText = validity?.label ?? (stopping ? firstIssueLabels.stopping : statusLabel(data.status));
  const badge = <StatusBadge tone={validity?.tone ?? (stopping ? "info" : statusTone(data.status))}>
    {`${statusText}${data.staging ? " · STAGING" : ""}${!renewal && !stopping && phase === "verifying" ? " · TXT 확인·검증 중" : ""}`}
  </StatusBadge>;
  // A-27: while servers use it, 「삭제」 is hidden (CertificateDetailActions) and this fact says why.
  // Same condition as the actions' delete form: a write path, and not a held issued certificate.
  const deleteBlocked = actions != null && data.linkedServers.length > 0 && !(restore && data.status === "issued");

  const page = (
    <section className={layout.page}>
      {live ? <IssuancePoller
        delay={renewal === "retrying" ? 30_000 : 2_000}
        slowAfter={renewal === "cleaning" ? 60_000 : undefined}
      /> : null}
      <PageHeader
        title={data.alias ?? data.domains.primary ?? "인증서"}
        description={data.alias ? data.domains.primary : undefined}
        status={
          heldIssue
            ? <StatusBadge tone="warning">보류 · 복원 후 확인</StatusBadge>
            : <>
                {renewal ? <span className={styles.renewalStatus}>
                  {badge}
                  <StatusBadge tone={renewal === "awaiting-txt" ? "warning" : "info"}>{(data.source === "manual" ? replacementLabels : data.firstIssue ? firstIssueLabels : renewalLabels)[renewal]}</StatusBadge>
                </span> : badge}
                {restore && <StatusBadge tone="warning" size="sm" dot={false}>{restore.holds.every((hold) => hold.step === "cleanup") ? "정리 보류" : "갱신 보류"}</StatusBadge>}
              </>
        }
        actions={actions}
        eyebrow={
          <Link href={basePath} className={linkClassName({ variant: "back" })}>
            <Icon name="arrowLeft" size={14} />
            인증서 목록
          </Link>
        }
      />

      {restore && <RestoreHoldNotice data={data} {...restore} />}

      {expired ? <Banner tone="error" title={data.source === "manual"
        ? (actions != null ? "만료된 인증서입니다. 새 인증서로 교체하세요." : "만료된 인증서입니다.")
        : renewLabel ? `만료된 인증서입니다. 「${renewLabel}」을 누르세요.` : "만료된 인증서입니다."} />
        : validity?.state === "early" && data.issuedAt ? <Banner tone="warning" title={<><Time value={data.issuedAt} precision="minutes" />부터 유효한 인증서입니다.</>} /> : null}

      {uncovered.length > 0 ? (
        <Banner tone="warning" title="교체 완료 — 커버리지 경고">새 인증서가 연결 서버의 다음 이름을 포함하지 않습니다: {uncovered.join(", ")}</Banner>
      ) : null}

      <div className={layout.page}>
        <Surface firstInPage title="인증서 정보">
          <Facts
            columns={2}
            items={[
              ...(data.alias ? [{ term: "별칭", value: data.alias }] : []),
              { term: "도메인", value: data.domains.all, mono: true },
              {
                term: "종류",
                value:
                  data.source === "manual"
                    ? "수동 등록"
                    : `Let's Encrypt (ACME · ${
                        data.challengeType === "dns-01"
                          ? data.dnsProvider === "cloudflare"
                            ? "DNS-01 자동 · Cloudflare"
                            : "DNS-01 수동 TXT"
                          : "HTTP-01"
                      })`,
              },

              ...(!heldIssue || data.issuedAt ? [{ term: "발급일", value: data.issuedAt ? <Time value={data.issuedAt} /> : "—", mono: true }] : []),
              ...(!heldIssue || data.expiresAt ? [{ term: "만료일", value: data.expiresAt ? <Time value={data.expiresAt} /> : "—", mono: true }] : []),
              ...(data.source === "acme" && (!heldIssue || data.lastAttemptAt)
                ? [{ term: "마지막 시도", value: data.lastAttemptAt ? <Time value={data.lastAttemptAt} /> : "—", mono: true }] : []),
              ...(restore ? [{
                term: "멈춘 작업",
                value: restore.holds.map((hold) => `${holdKind(hold)} · ${holdStep(hold).replace(/\(수동 DNS\)$/, "")}(백업 당시)`).join(", "),
              }] : []),
              ...(data.source === "acme" ? [{ term: "실패 횟수", value: String(data.failureCount), mono: true }] : []),
              ...(account ? [{
                term: "ACME 계정",
                wide: true,
                value: <>
                  {account.email} · {account.ca === "custom"
                    ? account.directoryHost ? `사용자 지정 CA (${account.directoryHost})` : "사용자 지정 CA"
                    : account.ca === "staging" ? "Let's Encrypt 스테이징" : "Let's Encrypt 운영"} · 이 서버에 처음 기록 <Time value={account.recordedAt} precision="date" />
                </>,
              }] : []),
              ...(deleteBlocked ? [{
                term: "삭제",
                wide: true,
                value: <>
                  <StatusBadge tone="neutral" size="sm">삭제할 수 없음</StatusBadge>
                  <span className={styles.factQualifier}>{`연결된 서버 ${data.linkedServers.length}개에서 이 인증서를 빼야 합니다.`}</span>
                </>,
              }] : []),
            ]}
          />
        </Surface>

        {!restore && data.txtCleanupFailing ? (
          <Banner tone="warning" title="Cloudflare의 TXT 레코드를 아직 지우지 못했습니다">
            30초마다 다시 시도합니다. Cloudflare가 응답하지 않으면 하루쯤 걸릴 수 있습니다. 바로 발급하려면 새 인증서를 HTTP-01이나 수동 TXT로 만드세요.
          </Banner>
        ) : null}
        {!restore && data.source === "manual" && data.afterIssue === "apply" ? (
          <Banner tone="warning" title={replacementRetryTitle} output={data.lastError ?? undefined} />
        ) : null}
        {!restore && data.source === "acme" && data.lastError ? (
          data.dnsCheckStopped ? (
            <Banner
              tone={manualRenewalStopped ? "warning" : "error"}
              title={manualRenewalStopped
                ? "수동 갱신이 DNS 확인에서 멈췄습니다 — 지금 인증서는 그대로 쓰입니다"
                : "DNS 확인에서 멈췄습니다 — 인증기관에 요청하지 않았습니다"}
            >
              <div className={styles.dnsStopNotice}>
                {data.stoppedDnsNames?.length
                  ? <p>DNS에서 <strong>{data.stoppedDnsNames.join(", ")}</strong>의 주소(A·AAAA)를 찾지 못해 요청하지 않았습니다.</p>
                  : <p>{data.lastError}</p>}
                {!manualRenewalStopped && data.stoppedDnsNames?.length
                  && data.lastError.includes("레코드를 방금 만들었다면") ? (
                    <p>{data.lastError.slice(data.lastError.indexOf("레코드를 방금 만들었다면"))}{!data.lastError.endsWith("다시 발급하세요.") && " 그 뒤에 다시 발급하세요."}</p>
                  ) : null}
                <p>공개 DNS와 다르게 답하는 환경이면 「DNS 확인 없이 {manualRenewalStopped ? "갱신" : "다시 발급"}」을 쓰세요.</p>
              </div>
            </Banner>
          ) : <Banner tone={data.afterIssue ? "warning" : "error"} title={data.afterIssue ? (data.afterIssueMode === "renew" ? afterRenewalTitles : afterIssueTitles)[data.afterIssue] : "마지막 발급/갱신 실패"} output={data.lastError}>
            {data.afterIssue === "not-applied" && data.afterIssueMode === "renew"
              ? `자동으로 다시 적용하지 않아 nginx가 이전 인증서를 계속 쓸 수 있습니다.${renewLabel ? ` 「${renewLabel}」을 누르면 다시 시도합니다.` : ""}`
              : undefined}
          </Banner>
        ) : null}

        {!restore && dnsPanel}
        <Surface
          title="연결된 서버"
          tag={
            <StatusBadge tone="neutral" size="sm" dot={false}>
              {data.linkedServers.length}개
            </StatusBadge>
          }
          flush
        >
          <Table label="연결된 서버">
            <thead>
              <tr>
                <Th>서버</Th>
                <Th align="end">포트</Th>
              </tr>
            </thead>
            <tbody>
              {data.linkedServers.length === 0 ? (
                <Tr>
                  <Td colSpan={2}>
                    <EmptyState
                      title="연결된 서버가 없습니다"
                    />
                  </Td>
                </Tr>
              ) : null}
              {data.linkedServers.map((s) => (
                <Tr key={s.id}>
                  <Td cell="primary">
                    <Link href={`${serverBasePath}/${encodeURIComponent(s.id)}`}>
                      {s.serverName}
                    </Link>
                  </Td>
                  <Td numeric label="포트">
                    {s.tlsPort}
                  </Td>
                </Tr>
              ))}
            </tbody>
          </Table>
        </Surface>
        {data.source === "acme" && (data.issueLog.length > 0 || live) ? (
          <IssueLogPanel entries={data.issueLog} live={live} />
        ) : null}
      </div>
    </section>
  );
  // Around both places with a stop button, the header's actions and the TXT panel.
  return <StopRefusalScope>{page}</StopRefusalScope>;
}
