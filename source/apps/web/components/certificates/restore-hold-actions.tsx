"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Banner, Button, ConfirmDialog } from "@repo/ui";
import { REQUEST_TIME_OVER, backupRequest, failure, type BackupSchema } from "@/app/admin/backups/backup-api";
import { TIMEOUT_RELOAD } from "@/lib/api-transport";

export type RestoreHold = BackupSchema<"BackupRestoreHold"> & { mode?: "initial" | "renew" | null };
export type HoldResult = { ok: boolean; message: string };

export function RestoreHoldActions({ hold, rest = [], restartLabel, showRelease = true, detail = false, onResult }: {
  hold: RestoreHold;
  /** The other open holds of the same certificate: 「보류 풀기」 releases them in the same press. */
  rest?: RestoreHold[];
  restartLabel: string;
  showRelease?: boolean;
  detail?: boolean;
  onResult?: (result: HoldResult) => void;
}) {
  const router = useRouter();
  const [confirm, setConfirm] = useState(false);
  const [running, setRunning] = useState<"restart" | "release">();
  const pending = running !== undefined;
  const [done, setDone] = useState(false);
  const [result, setResult] = useState<HoldResult>();

  async function resolve(operation: "restart" | "release") {
    if (pending || done || (operation === "restart" ? hold.orphan : !confirm)) return;
    setRunning(operation);
    const report = onResult ?? setResult;
    // One restart clears every hold of the certificate in the API; a release clears only its own.
    const ids = operation === "release" ? [hold, ...rest].map(({ id }) => id) : [hold.id];
    try {
      for (const id of ids) {
        try {
          await backupRequest(`/restore/holds/${encodeURIComponent(id)}/${operation}`, undefined, "POST");
        } catch (error) {
          // One of several is no longer open: somebody else cleared it meanwhile.
          if (ids.length === 1 || failure(error).code !== "not_found") throw error;
        }
      }
      setDone(true);
      setConfirm(false);
      report({ ok: true, message: operation === "release" ? "보류를 풀었습니다." : "현재 설정으로 새 작업을 시작했습니다." });
      router.refresh();
    } catch (error) {
      setConfirm(false);
      const { code, message } = failure(error, TIMEOUT_RELOAD);
      report({ ok: false, message });
      // Some of several, or the only one without an answer in time, may be cleared: the page then shows what is left.
      if (ids.length > 1 || code === REQUEST_TIME_OVER) router.refresh();
    } finally {
      setRunning(undefined);
    }
  }

  const restart = !hold.orphan && <Button variant={detail ? "primary" : "secondary"} size={detail ? undefined : "sm"}
    pending={running === "restart"} pendingLabel="시작 중…" disabled={pending || done} onClick={() => void resolve("restart")}>{restartLabel}</Button>;
  return <>
    {detail && restart}
    {showRelease && <>
      <Button variant="secondary" size={detail ? undefined : "sm"} pending={running === "release"} pendingLabel="푸는 중…"
        disabled={pending || done} onClick={() => setConfirm(true)}>보류 풀기</Button>
      <ConfirmDialog portal={!detail} open={confirm} onClose={() => setConfirm(false)} title="보류 풀기" target={hold.displayName}
        description="예전 주문을 버립니다."
        confirmLabel="보류 풀기" pending={pending} onConfirm={() => void resolve("release")} />
    </>}
    {!detail && restart}
    {result && <Banner tone={result.ok ? "success" : "error"} title={result.message} />}
  </>;
}
