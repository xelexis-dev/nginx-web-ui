"use client";

import { formatTimeWithZone } from "@repo/presentation/time";
import { useTimeZone } from "@/components/time/time";

import { startTransition, useActionState, useEffect, useRef, useState } from "react";
import { Banner, Button, ConfirmDialog, Icon } from "@repo/ui";
import { NodeErrorCard, type NodeErrorCardProps } from "@/components/node-error";
import type { NodeResult } from "@/lib/node-result";
import historyStyles from "@/components/history/history.module.css";
import { rollbackDescription } from "@/components/history/rollback-description";
import { useApiAction } from "@/lib/use-api-action";
interface RollbackResponse { output: string }

/**
 * `outcome`: what the gateway knows about the end (see `NodeErrorCardProps`). `timedOut`: the browser itself got no
 * usable answer, so the rollback may have run.
 */
type RollbackState = (NodeResult<RollbackResponse> & { outcome?: NodeErrorCardProps["outcome"] })
  | { ok: false; error: string; timedOut?: boolean } | null;

interface NodeRollbackProps {
  nodeId: string;
  nodeName: string;
  snapshotId: string;
  iso: string;
  retryHref: string;
  listHref: string;
  /** Read by the page; null or missing means unknown. */
  pendingCount?: number | null;
}

export function NodeRollbackButton({ nodeId, nodeName, snapshotId, iso, retryHref, listHref, pendingCount }: NodeRollbackProps) {
  const rollbackAction = useApiAction<RollbackState>({ id: "node.rollbackNodeSnapshot", args: [nodeId, snapshotId] });

  const [result, formAction, pending] = useActionState<RollbackState, FormData>(rollbackAction, null);

  const formRef = useRef<HTMLFormElement>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  useEffect(() => { if (result !== null) setConfirmOpen(false); }, [result]);

  const zone = useTimeZone();
  const snapshotLabel = formatTimeWithZone(iso, zone);

  return (
    <div className={historyStyles.rollbackCell}>
      <form
        // Not the command: React calls this for a press from before the page was ready, and no `onSubmit`.
        action={() => setConfirmOpen(true)}
        ref={formRef}
        onSubmit={(event) => { event.preventDefault(); setConfirmOpen(true); }}
      >
        <Button type="submit" variant="secondary" pending={pending} pendingLabel="롤백 중…">
          <Icon name="rotateCcw" size={16} />
          이 스냅샷으로 롤백
        </Button>
      </form>
      <ConfirmDialog open={confirmOpen} onClose={() => setConfirmOpen(false)} title="이 스냅샷으로 롤백"
        description={rollbackDescription(pendingCount)} target={`${nodeName} · ${snapshotLabel}`} confirmLabel="이 스냅샷으로 롤백" pending={pending}
        onConfirm={() => { if (formRef.current && !pending) startTransition(() => formAction(new FormData(formRef.current!))); }} />

      {result && (result.ok ? (
        <Banner tone="success" role="status" title="롤백 완료 — nginx -t 통과, reload 완료" output={result.value.output} />
      ) : "kind" in result && result.outcome === "not_started" ? (
        <Banner tone="error" role="alert" title="롤백 실패 — 이전 설정을 유지합니다." output={result.message} />
      ) : (
        <NodeErrorCard
          failure={"kind" in result ? result : { kind: "node_error", message: result.error }}
          outcome={"kind" in result ? result.outcome : result.timedOut ? "unconfirmed" : undefined}
          command="rollback"
          nodeId={nodeId}
          retryHref={retryHref}
          listHref={listHref}
          subject="그 스냅샷을"
        />
      ))}
    </div>
  );
}
