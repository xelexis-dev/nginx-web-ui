"use client";

import Link from "next/link";
import { useActionState, useState } from "react";
import { Banner, Button, ConfirmDialog, buttonClassName } from "@repo/ui";
// 로컬·노드가 같은 액션 행을 쓰므로 §9 카드가 이 안에 있어야 한다 —
// `components/upstreams/upstream-form.tsx` 헤더와 같은 판단.
import { NodeErrorCard } from "@/components/node-error";
import type { NodeActionState, NodeFormAction } from "@/lib/node-action-state";
import { useActionQuestion } from "@/lib/use-action-question";
import { useApiAction } from "@/lib/use-api-action";
import { CancelIssuanceButton, useStopRefusal } from "./cancel-button";
import { RestoreHoldActions, type HoldResult, type RestoreHold } from "./restore-hold-actions";
// 라우트 그룹의 시트를 그대로 들여온다 — 이유는 `certificate-list.tsx` 헤더.
import styles from "@/app/(app)/certificates/certificates.module.css";

const INITIAL: NodeActionState = { ok: false };

export interface CertificateDetailActionsProps {
  id: string;
  /** A certificate held after a restore: its two actions stand in for the usual ones. */
  hold?: { hold: RestoreHold; rest?: RestoreHold[]; restartLabel: string; showRelease: boolean };
  targetName?: string;
  /**
   * 중단 버튼이 `POST` 할 경로. **여기서 `id` 로 조립하지 않는다** — 노드 상세는
   * 중계 라우트를 넘겨야 하고, 조립하면 노드 화면의 중단이 게이트웨이 자신의
   * 발급을 끊으러 간다(`CancelIssuanceButton` 문서).
   */
  cancelPath: string;
  local?: boolean;
  stopTarget?: string;
  activeJob?: boolean;
  /** 「설정 수정」이 갈 곳. 로컬/노드의 이 인증서 수정 화면. */
  editHref: string;
  /**
   * 「인증서 교체」(수동 등록 전용)가 갈 곳. `null` 이면 버튼이 사라지고 수동
   * 인증서에는 「삭제」만 남는다.
   *
   * **`boolean` 하나로 대신하지 않는다** — 「그릴까 말까」와 「어디로 보낼까」가
   * 갈라지면 아직 없는 화면에도 버튼이 그려지고 아무 검사도 그걸 못 잡는다
   * (`CertificateListWrite.importHref` 와 같은 규칙). 노드에 교체 화면이 없던
   * 시기에 이 자리를 지켜준 것이 그 규칙이다.
   */
  replaceHref: string | null;
  status: "issuing" | "issued" | "failed" | "awaiting-dns";
  linkedCount: number;
  source: "acme" | "manual";
  challengeType: "http-01" | "dns-01";
  renewLabel?: string;
  /** DNS-01 주문이 CA 검증 단계로 넘어간 상태 — TXT 패널이 없어 여기서 중단을 제공한다. */
  dnsVerifying: boolean;
  dnsCheckStopReason?: string | null;
  /**
   * 넷 다 로컬 액션도 노드 액션도 그대로 들어간다 — **`ActionState` 로 되돌리지
   * 마라**(`NodeFormAction` 문서). 되돌리면 노드가 죽어도 §9 카드가 안 나온다.
   */
  retryAction: NodeFormAction;
  renewAction: NodeFormAction;
  renewDnsAction: NodeFormAction;
  deleteAction: NodeFormAction;
}

/**
 * 상세 페이지 액션: 다시 발급(failed) / 지금 갱신(issued, reload 수반) / 중단
 * (진행 중일 때) / 삭제(연결 서버 0일 때만). 각 버튼은 독립 form +
 * useActionState — 기존 detail-actions 패턴과 동일. 수동 등록(source ===
 * "manual") 인증서는 ACME 재시도/갱신 대신 "인증서 교체" 링크를 보여준다 —
 * 삭제는 공통.
 *
 * **로컬 상세와 노드 상세가 같은 것을 렌더한다.** 다른 것은 넘기는 액션 넷과
 * 세 경로(`cancelPath`·`editHref`·`replaceHref`)뿐이다.
 */
export function CertificateDetailActions({
  id,
  hold,
  targetName,
  cancelPath,
  local,
  stopTarget,
  activeJob,
  editHref,
  replaceHref,
  status,
  linkedCount,
  source,
  challengeType,
  renewLabel,
  dnsVerifying,
  dnsCheckStopReason,
  retryAction,
  renewAction,
  renewDnsAction,
  deleteAction,
}: CertificateDetailActionsProps) {
  const [retryState, retryFormAction, retryPending] = useActionState(
    useApiAction<NodeActionState>(retryAction),
    INITIAL,
  );
  const [renewState, renewFormAction, renewPending] = useActionState(
    useApiAction<NodeActionState>(renewAction),
    INITIAL,
  );
  const [dnsRenewState, dnsRenewFormAction, dnsRenewPending] = useActionState(
    useApiAction<NodeActionState>(renewDnsAction),
    INITIAL,
  );
  const [deleteState, deleteFormAction, deletePending] = useActionState(
    useApiAction<NodeActionState>(deleteAction),
    INITIAL,
  );

  const { form, question } = useActionQuestion(id, deleteFormAction, deletePending || linkedCount > 0);
  // Two buttons send the same form; only the pressed one shows the wait.
  const [skipDns, setSkipDns] = useState(false);
  // Results of the buttons that send their own request: shown below the row while that button is there.
  const [stopResult, setStopResult] = useState<{ key: string; tone: "info" | "error"; message: string } | null>(null);
  const refusal = useStopRefusal();
  const [holdResult, setHoldResult] = useState<(HoldResult & { ids: string[] }) | null>(null);

  const stops: { key: string; label: string; stopTarget?: string }[] = hold || source === "manual" ? []
    : local
      ? stopTarget ? [{ key: stopTarget, stopTarget, label: status === "issued" ? "갱신 중단" : dnsVerifying ? "검증 중단" : "발급 중단" }] : []
      : [
          ...(status === "issuing" ? [{ key: "issuing", label: "발급 중단" }] : []),
          ...(status !== "issuing" && dnsVerifying ? [{ key: "verifying", label: "검증 중단" }] : []),
          ...(renewPending ? [{ key: "renewing", label: "갱신 중단" }] : []),
        ];
  // The one message about a stop. A refusal outlasts its button; anything else is about the button still there.
  const stopKept = stopResult !== null && stops.some(({ key }) => key === stopResult.key);
  const stopMessage = refusal?.message ? { tone: "error" as const, message: refusal.message } : stopKept ? stopResult : null;
  // On a node the next job has a stop with the same key: what was said about this one ends with it.
  if (stopResult && !stopKept) setStopResult(null);

  return (
    <div className={styles.detailActions}>
      <div className={styles.actionsRow}>
        {hold ? (
          <RestoreHoldActions key={hold.hold.id} {...hold} detail
            onResult={(result) => {
              refusal?.tell(null);
              // It is about all of them: after a failure it stays with the holds that are left.
              setHoldResult({ ids: [hold.hold, ...hold.rest ?? []].map((held) => held.id), ...result });
            }} />
        ) : source === "manual" ? (
          replaceHref ? (
            <Link
              href={replaceHref}
              className={buttonClassName({ variant: "secondary" })}
            >
              인증서 교체
            </Link>
          ) : null
        ) : (
          <>
            {status === "failed" && !activeJob ? (
              <form action={retryFormAction} className={styles.actionsRow}>
                <input type="hidden" name="id" value={id} />
                <Button type="submit" pending={retryPending && !skipDns} pendingLabel="요청 중…" disabled={retryPending} onClick={() => setSkipDns(false)}>
                  다시 발급
                </Button>
                {dnsCheckStopReason && challengeType === "http-01" ? (
                  <Button type="submit" name="skipDnsCheck" value="true" variant="secondary"
                    pending={retryPending && skipDns} pendingLabel="요청 중…" disabled={retryPending} onClick={() => setSkipDns(true)}>
                    DNS 확인 없이 다시 발급
                  </Button>
                ) : null}
              </form>
            ) : null}
            {renewLabel && challengeType === "http-01" ? (
              <form action={renewFormAction} className={styles.actionsRow}>
                <input type="hidden" name="id" value={id} />
                <Button type="submit" pending={renewPending && !skipDns} pendingLabel="갱신 중…" disabled={renewPending} onClick={() => setSkipDns(false)}>
                  {renewLabel}
                </Button>
                {dnsCheckStopReason ? (
                  <Button type="submit" name="skipDnsCheck" value="true" variant="secondary"
                    pending={renewPending && skipDns} pendingLabel="갱신 중…" disabled={renewPending} onClick={() => setSkipDns(true)}>
                    DNS 확인 없이 갱신
                  </Button>
                ) : null}
              </form>
            ) : null}
            {renewLabel && challengeType === "dns-01" ? (
              <form action={dnsRenewFormAction}>
                <input type="hidden" name="id" value={id} />
                <Button type="submit" pending={dnsRenewPending} pendingLabel="갱신 시작 중…">
                  {renewLabel}
                </Button>
              </form>
            ) : null}
            {stops.map(({ key, ...stop }) => <CancelIssuanceButton key={key} cancelPath={cancelPath} {...stop} duringAction={key === "renewing"} onRefused={refusal?.tell}
              onError={(message) => setStopResult(message === null ? null : { key, tone: "error", message })}
              // Only the renewal on a node goes on after an accepted stop and says nothing of it. The other two end
              // there with the answer, and here the status turns to 「… 중단 중」: the changed state is the answer.
              onAccepted={key === "renewing" ? () => setStopResult({ key, tone: "info", message: "중단을 요청했습니다." }) : undefined} />)}
          </>
        )}
        {/* A blocked delete is hidden; the detail's 「삭제」 fact says why (A-27). */}
        {(!hold || status !== "issued") && linkedCount === 0 && <form {...form}>
          <input type="hidden" name="id" value={id} />
          <Button
            type="submit"
            variant="dangerOutline"
            pending={deletePending}
            pendingLabel="삭제 중…"
          >
            삭제
          </Button>
        </form>}
        {/* 설정 수정은 ID를 유지하므로 연결된 서버가 끊기지 않는다. 발급 중에는
            값이 바뀌면 진행 중인 주문과 어긋나므로 숨긴다(액션도 거부한다).
            While work is held the API refuses the save too, so the link comes back with the cleared hold. */}
        {source === "acme" && status !== "issuing" && !activeJob && !hold ? (
          <Link
            href={editHref}
            className={buttonClassName({ variant: "secondary" })}
          >
            설정 수정
          </Link>
        ) : null}
      </div>
      <ConfirmDialog
        {...question}
        open={question.open && linkedCount === 0}
        title="삭제"
        description="이 인증서를 삭제하시겠습니까?"
        target={targetName ?? id}
        confirmLabel="삭제"
        pendingLabel="삭제 중…"
        pending={deletePending}
      />
      {stopMessage ? <Banner tone={stopMessage.tone} title={stopMessage.message} /> : null}
      {hold && holdResult?.ids.includes(hold.hold.id) ? (
        <Banner tone={holdResult.ok ? "success" : "error"} title={holdResult.message} />
      ) : null}
      {renewState.ok ? (
        <Banner
          tone="success"
          title="갱신 완료"
        />
      ) : null}
      {/* 노드 액션이 낸 「닿지 못함」·「버전 불일치」 등은 빨간 한 줄이 아니라 §9
          카드다 — 어느 쪽을 올려야 하는지, 다시 연결하려면 어디로 가야 하는지를
          그 카드만 말해준다. 로컬 액션은 `nodeError` 를 채우는 일이 없어 지금까지와
          같은 배너로 그대로 떨어진다(동작 무변화). */}
      {[retryState, renewState, dnsRenewState, deleteState].map((s, i) =>
        s === renewState && dnsCheckStopReason && s.error === dnsCheckStopReason ? null
          : s.nodeError ? <NodeErrorCard key={i} {...s.nodeError}
              command={s === renewState || s === dnsRenewState ? "certificate" : undefined} />
          : s.error ? <Banner key={i} tone="error" title={s.error} />
          : null,
      )}
    </div>
  );
}
