"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Banner, Button, linkClassName } from "@repo/ui";
import { Time } from "@/components/time/time";
import { TIMEOUT_RELOAD } from "@/lib/api-transport";
import { BACKUPS, backupRequest, failure, type BackupSchema, type Failure } from "./backup-api";
import styles from "./backup.module.css";

export type RestoreRecord = BackupSchema<"BackupRestoreRecord"> & {
  previousSchedule?: Pick<BackupSchema<"BackupSettings">, "enabled" | "localTime" | "keepScheduled"> | null;
};

export function RestoreRefreshBanner({ onRefresh, settings = false }: { onRefresh: () => void; settings?: boolean }) {
  return <Banner tone="error" title={settings ? "복원 기록 또는 백업 설정이 바뀌었습니다" : "다른 복원 기록이 있습니다"}
    action={<Button variant="secondary" size="sm" onClick={onRefresh}>새로고침</Button>}>
    {settings
      ? "새로고침해 최신 백업 키와 저장 위치를 확인한 뒤 다시 시도하세요."
      : "이 안내를 연 뒤에 이 설치를 다시 복원했습니다. 아무것도 바뀌지 않았습니다. 새로고침해 최신 안내를 확인한 뒤 다시 누르세요."}
  </Banner>;
}

/** `openHolds`: the jobs still held now. Without it the number counted at the restore stands in, which never gets smaller. */
export function RestoreNotice({ record, openHolds }: { record: RestoreRecord | null; openHolds?: number }) {
  if (!record || record.acknowledgedAt) return null;
  return <UnacknowledgedNotice key={record.epoch} record={record} held={openHolds ?? record.heldJobCount} />;
}

function UnacknowledgedNotice({ record, held }: { record: RestoreRecord; held: number }) {
  const router = useRouter();
  const [acknowledged, setAcknowledged] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<Failure>();
  const stale = error?.code === "restore_refresh_needed";

  async function acknowledge() {
    if (pending || stale) return;
    setPending(true);
    setError(undefined);
    try {
      const input: BackupSchema<"BackupRestoreAcknowledgeInput"> = { epoch: record.epoch };
      await backupRequest("/restore/acknowledge", input);
      setAcknowledged(true);
      router.refresh();
    } catch (error) {
      setError(failure(error, TIMEOUT_RELOAD));
    } finally {
      setPending(false);
    }
  }

  if (acknowledged) return null;
  return <div className={styles.restoreNotice}>
    <Banner tone="warning" title="백업에서 복원했습니다 — 관리자가 확인할 일이 있습니다"
      action={<Button variant="secondary" size="sm" pending={pending} pendingLabel="확인 중…" disabled={stale} onClick={acknowledge}>확인했습니다</Button>}>
      <p><Time value={record.restoredAt} />에 <Time value={record.archiveCreatedAt} /> 백업({record.sourceVersion} · {record.sourceArchitecture.toUpperCase()})에서 복원했습니다.</p>
      <ul className={styles.restoreNoticeList}>
        <li><strong>백업 시각 뒤에 한 토큰 해지와 비밀번호 변경이 되돌아갔습니다.</strong> 다시 하세요.{" "}
          <Link className={linkClassName()} href="/account/tokens">액세스 토큰</Link></li>
        {held > 0 && <li><strong>인증서 작업 {held}건을 멈춰 두었습니다.</strong> 하나씩 확인하고 새로 시작하세요.{" "}
          <Link className={linkClassName()} href={`${BACKUPS}/restore#held`}>멈춘 작업 {held}건 보기</Link></li>}
        <li><strong>자동 백업이 꺼져 있습니다.</strong> 백업 키와 저장 위치를 확인한 뒤 켜세요.{" "}
          <Link className={linkClassName()} href={`${BACKUPS}/settings`}>자동 백업 설정</Link></li>
      </ul>
    </Banner>
    {stale ? <RestoreRefreshBanner onRefresh={() => window.location.reload()} />
      : error && <Banner tone="error" title={error.message} />}
  </div>;
}
