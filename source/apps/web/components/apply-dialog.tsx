"use client";

import { useActionState, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Button, Icon, Modal, StatusBadge } from "@repo/ui";
import type { OperationsTarget } from "@repo/presentation/operations-target";
import type { ConfigDiff } from "@/lib/config-diff";
import {
  DIFF_MARKERS,
  diffCounts,
  pendingIntro,
} from "@/lib/config-diff-summary";
import { useApiAction } from "@/lib/use-api-action";
import {
  applyResultToast,
  type ApplyBarAction,
  type ApplyBarResult,
} from "./apply-bar";
import { useToast } from "./notifications/toast-provider";
import { useShellAdmin } from "./operations/shell-role";
import { ConfigDiffView } from "./config-diff-view";
import { RenderedDiffView, type RenderedDiffState } from "./rendered-diff-view";
import type { RemoteRenderedDiffResult } from "@repo/contracts";
import styles from "./apply-dialog.module.css";

export interface ApplyDialogProps {
  open: boolean;
  onClose: () => void;
  canApply: boolean;
  target: OperationsTarget;
  targetLabel: string;
  pendingCount: number;
  pendingHasBaseline: boolean;
  pendingDiff: ConfigDiff;
  names?: Record<string, string>;
  applyAction: ApplyBarAction;
}
/** Says the end of an apply as soon as it is known. The refresh of the same answer holds the new state back until the
 * page is read, and a node that no longer answers takes the dialog away in that very step: an effect would never run. */
export function useReviewAction(applyAction: ApplyBarAction) {
  const { toast } = useToast();
  const admin = useShellAdmin();
  const send = useApiAction<ApplyBarResult | null>(applyAction);
  return async (state: ApplyBarResult | null, form: FormData) => {
    const result = await send(state, form);
    if (result && result !== state) toast(applyResultToast(result, admin));
    return result;
  };
}
/** Closes the dialog together with the new state. The success was said when its answer came. */
export function CloseAfterSuccess({
  result,
  onSuccess,
}: {
  result: ApplyBarResult | null;
  onSuccess: () => void;
}) {
  const seen = useRef<ApplyBarResult | null>(null);
  useEffect(() => {
    if (!result || result === seen.current) return;
    seen.current = result;
    if (result.ok) onSuccess();
  }, [result, onSuccess]);
  return null;
}
const reviewTabs = ["changes", "rendered"] as const;
type ReviewTab = (typeof reviewTabs)[number];

function useApplyReview({ target, count, disabled, active }: {
  target: OperationsTarget;
  count: number;
  disabled: boolean;
  active: boolean;
}) {
  const id = useId();
  const [tab, setTab] = useState<ReviewTab>("changes");
  const [request, setRequest] = useState(0);
  const [result, setResult] = useState<RenderedDiffState>({ status: "loading" });
  const tabs = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const scrollOffsets = useRef({ changes: 0, rendered: 0 });
  const nodeId = target.kind === "node" ? target.id : null;
  const scope = active ? (nodeId ?? "local") : null;
  const [previousScope, setPreviousScope] = useState(scope);
  if (scope !== previousScope) {
    setPreviousScope(scope);
    setTab("changes");
    setRequest(0);
    setResult({ status: "loading" });
  }
  useEffect(() => {
    scrollOffsets.current = { changes: 0, rendered: 0 };
  }, [scope]);
  useEffect(() => {
    if (!scope || !request) return;
    const controller = new AbortController();
    const prefix = nodeId ? `/nodes/${encodeURIComponent(nodeId)}` : "";
    const query = new URLSearchParams({ path: `${prefix}/apply/rendered-diff` });
    void fetch(`/api/ui/v1/views?${query}`, { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error("rendered-diff");
        return await response.json() as RemoteRenderedDiffResult;
      })
      .then((value) => {
        if (!controller.signal.aborted) setResult(value);
      }, () => {
        if (!controller.signal.aborted) setResult({ status: "unavailable" });
      });
    return () => controller.abort();
  }, [nodeId, request, scope]);

  useEffect(() => {
    const body = scroller.current?.parentElement;
    if (body) body.scrollTop = scrollOffsets.current[tab];
  }, [scope, tab]);

  function select(next: ReviewTab) {
    if (next === tab) return;
    scrollOffsets.current[tab] = scroller.current?.parentElement?.scrollTop ?? 0;
    setTab(next);
    if (next === "rendered" && !request) setRequest(1);
  }

  const headerEnd = active && (
      <div ref={tabs} className={styles.tabs} role="tablist" aria-label="설정 적용 보기"
        onKeyDown={(event) => {
          if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
          event.preventDefault();
          const next = event.key === "Home" ? "changes"
            : event.key === "End" ? "rendered" : tab === "changes" ? "rendered" : "changes";
          select(next);
          tabs.current?.querySelector<HTMLButtonElement>(`[data-tab="${next}"]`)?.focus();
        }}>
        {reviewTabs.map((name) => (
          <button key={name} type="button" role="tab" id={`${id}-${name}`} data-tab={name}
            aria-controls={`${id}-${name}-panel`} aria-selected={tab === name} tabIndex={tab === name ? 0 : -1}
            disabled={disabled} onClick={() => select(name)}>
            {name === "changes" ? <>변경 목록 <span>{count}</span></>
              : <>nginx 설정 보기 {result.status === "ready" && <span>{result.files.length + result.namesOnly.length}</span>}</>}
          </button>
        ))}
      </div>
  );
  const panels = (children: ReactNode) => active && (
    <>
      <div className={styles.panel} role="tabpanel" id={`${id}-changes-panel`} aria-labelledby={`${id}-changes`}
        tabIndex={0} hidden={tab !== "changes"} inert={disabled}>
        {children}
      </div>
      <div className={styles.panel} role="tabpanel" id={`${id}-rendered-panel`} aria-labelledby={`${id}-rendered`}
        tabIndex={0} hidden={tab !== "rendered"} inert={disabled}>
        {request > 0 && <RenderedDiffView result={result} onRetry={() => {
          setResult({ status: "loading" });
          setRequest(request + 1);
        }} />}
      </div>
    </>
  );
  return { headerEnd, panels, scroller };
}
export function ApplyDialog({
  open,
  onClose,
  canApply,
  target,
  targetLabel,
  pendingCount,
  pendingHasBaseline,
  pendingDiff,
  names,
  applyAction,
}: ApplyDialogProps) {
  const [result, formAction, pending] = useActionState<
    ApplyBarResult | null,
    FormData
  >(useReviewAction(applyAction), null);
  const id = useId();
  const empty = pendingHasBaseline && pendingCount === 0;
  const pendingMessage = pendingIntro(pendingDiff, canApply);
  const { headerEnd, panels, scroller } = useApplyReview({ target, count: pendingCount, disabled: pending, active: open && !empty });
  const counts = diffCounts(pendingDiff);
  const label = targetLabel + "에 적용";
  return (
    <Modal
      open={open}
      onClose={onClose}
      size={empty ? "default" : "review"}
      dismissible={!pending}
      headerEnd={headerEnd}
      title={canApply ? "설정 적용" : "미적용 변경"}
      description={
        !empty ? (
          <div className={styles.meta}>
            <span className={styles.targetCaption}>대상</span>
            {target.kind === "node" ? (
              <span className={styles.node}>
                <Icon name="server" size={12} />
                원격 노드
              </span>
            ) : null}
            <strong className={styles.targetName}>{targetLabel}</strong>
            <span className={styles.divider} aria-hidden />
            <span>
              {pendingHasBaseline ? "미적용 " : "적용 상태 확인 필요 · 미적용 "}
              <strong>{pendingCount}</strong>건
            </span>
            <ul className={styles.counts} aria-label="변경 종류별 건수">
              {(["added", "changed", "removed", "skipped"] as const).map(
                (kind) =>
                  counts[kind] ? (
                    <li key={kind} data-kind={kind}>
                      <span aria-hidden>{DIFF_MARKERS[kind].char}</span>{" "}
                      {kind === "skipped" ? "제외" : DIFF_MARKERS[kind].label}{" "}
                      {counts[kind]}
                    </li>
                  ) : null,
              )}
            </ul>
          </div>
        ) : undefined
      }
      footer={
        canApply && !empty ? (
          <>
            {pending ? (
              <span
                className={styles.progress}
                role="progressbar"
                aria-label="적용 중"
              />
            ) : null}
            <Button
              type="button"
              variant="secondary"
              disabled={pending}
              onClick={onClose}
            >
              취소
            </Button>
            <Button
              type="submit"
              form={id}
              pending={pending}
              pendingLabel="적용 중…"
              title={label}
              className={styles.submit}
            >
              <span className={styles.submitLabel}>{label}</span>
            </Button>
          </>
        ) : (
          <Button type="button" variant="secondary" onClick={onClose}>
            닫기
          </Button>
        )
      }
    >
      <div
        className={styles.body}
        ref={scroller}
        aria-busy={pending}
        data-target-kind={target.kind}
        data-target-id={target.kind === "node" ? target.id : undefined}
      >
        <form id={id} action={formAction} />
        {empty ? (
          <>
            <StatusBadge tone="success">모두 적용됨</StatusBadge>
            <p className={styles.lead}>
              적용할 변경이 없습니다.
            </p>
          </>
        ) : panels(
          <>
            {pendingMessage && <p className={styles.lead}>{pendingMessage}</p>}
            <div role="region" aria-label="미적용 변경 목록">
              <ConfigDiffView
                diff={pendingDiff}
                names={names}
                target={target}
                canEdit={canApply}
                onNavigate={onClose}
                disabled={pending}
              />
            </div>
          </>
        )}
      </div>
      {canApply ? (
        <CloseAfterSuccess result={result} onSuccess={onClose} />
      ) : null}
    </Modal>
  );
}
