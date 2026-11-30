"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Banner, Button, ConfirmDialog } from "@repo/ui";
import { backupRequest, failure, type BackupSchema } from "@/app/admin/backups/backup-api";

export type RestoreHold = BackupSchema<"BackupRestoreHold"> & { mode?: "initial" | "renew" | null };
export type HoldResult = { ok: boolean; message: string };

export function RestoreHoldActions({ hold, restartLabel, showRelease = true, detail = false, onResult }: {
  hold: RestoreHold;
  restartLabel: string;
  showRelease?: boolean;
  detail?: boolean;
  onResult?: (result: HoldResult) => void;
}) {
  const router = useRouter();
  const [confirm, setConfirm] = useState(false);
  const [pending, setPending] = useState(false);
  const [done, setDone] = useState(false);
  const [result, setResult] = useState<HoldResult>();

  async function resolve(operation: "restart" | "release") {
    if (pending || done || (operation === "restart" ? hold.orphan : !confirm)) return;
    setPending(true);
    const report = onResult ?? setResult;
    try {
      await backupRequest(`/restore/holds/${encodeURIComponent(hold.id)}/${operation}`, undefined, "POST");
      setDone(true);
      setConfirm(false);
      report({ ok: true, message: operation === "release" ? "보류를 풀었습니다." : "현재 설정으로 새 작업을 시작했습니다." });
      router.refresh();
    } catch (error) {
      setConfirm(false);
      report({ ok: false, message: failure(error).message });
    } finally {
      setPending(false);
    }
  }

  const restart = !hold.orphan && <Button variant={detail ? "primary" : "secondary"} size={detail ? undefined : "sm"}
    disabled={pending || done} onClick={() => void resolve("restart")}>{restartLabel}</Button>;
  return <>
    {detail && restart}
    {showRelease && <>
      <Button variant="secondary" size={detail ? undefined : "sm"} disabled={pending || done} onClick={() => setConfirm(true)}>보류 풀기</Button>
      <ConfirmDialog portal={!detail} open={confirm} onClose={() => setConfirm(false)} title="보류 풀기" target={hold.displayName}
        description="예전 주문을 버립니다. 주문을 다시 실행하거나 남아 있는 DNS TXT 레코드를 지우지 않습니다. 인증서가 남아 있으면 마지막 보류를 푼 뒤 원래 갱신 방식으로 돌아갑니다."
        confirmLabel="보류 풀기" pending={pending} onConfirm={() => void resolve("release")} />
    </>}
    {!detail && restart}
    {result && <Banner tone={result.ok ? "success" : "error"} title={result.message} />}
  </>;
}
