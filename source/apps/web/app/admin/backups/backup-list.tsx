"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import {
  Banner, Button, EmptyState, Icon, PageHeader, SettingRow, SettingRows, StatusBadge,
  Surface, Table, Td, Th, Tr, buttonClassName,
} from "@repo/ui";
import { formatTime, zoneLabel } from "@repo/presentation/time";
import { Time, ZoneLabel, ZoneSuffix, useTimeZone } from "@/components/time/time";
import { useToast } from "@/components/notifications/toast-provider";
import layout from "@/components/page-layout.module.css";
import styles from "./backup.module.css";
import { RestoreNotice, type RestoreRecord } from "./restore-notice";
import { BackupStorageStatus, RunHealth } from "./backup-health";
import { ArchiveStatus, KeyStatus } from "./backup-views";
import { BACKUPS, HOST_BACKUP_FOLDER, KIND, backupReason, backupRequest, backupScheduleTimes, backupSize, type BackupSchema } from "./backup-api";

type List = BackupSchema<"BackupList">;

export function BackupList({ initial, requestId, restore = null, openHolds }: { initial: List; requestId?: string; restore?: RestoreRecord | null; openHolds?: number }) {
  const [data, setData] = useState(initial);
  const [observed, setObserved] = useState(requestId);
  const { toast } = useToast();
  const zone = useTimeZone();
  const pending = data.requests.filter((row) => !row.finishedAt);
  const running = data.archives.some((row) => row.result === "running" && !row.historical);
  const activeRun = running && !data.storage.code;
  const blocked = !!data.storage.code || running || pending.length > 0;
  const hostFolder = data.settings.location === HOST_BACKUP_FOLDER;
  const { retryAt, regularAt, retryElapsed } = backupScheduleTimes(data.settings);

  useEffect(() => {
    if (!observed && pending.length === 0 && !running) return;
    let stopped = false;
    const refresh = async () => {
      try {
        const updated = await backupRequest<List>();
        if (stopped) return;
        setData(updated);
        const finished = updated.requests.find((row) => row.id === observed && row.finishedAt);
        if (finished) {
          const archive = updated.archives.find((row) => row.id === finished.archiveId);
          if (finished.result === "ok") {
            const created = archive && formatTime(archive.createdAt, zone, "minutes");
            toast({ key: finished.id, severity: "success", title: "백업을 만들었습니다",
              body: archive && `${created} 수동 백업 · ${backupSize(archive.sizeBytes)}` });
          } else {
            toast({ key: finished.id, severity: "error", title: "백업에 실패했습니다",
              body: backupReason(finished.result) ?? "백업을 만들지 못했습니다." });
          }
          setObserved(undefined);
          window.history.replaceState(null, "", BACKUPS);
        } else if (observed && !updated.requests.some((row) => row.id === observed)) {
          setObserved(undefined);
        }
      } catch {
        // The current view remains usable. Retry while a run is pending.
      }
    };
    const timer = window.setInterval(refresh, 4000);
    return () => { stopped = true; window.clearInterval(timer); };
  }, [observed, pending.length, running, toast]);

  const current = data.keys.find((key) => key.current);
  const archiveCounts = new Map<string, number>();
  for (const row of data.archives) {
    if (row.filePresent && row.keyId) archiveCounts.set(row.keyId, (archiveCounts.get(row.keyId) ?? 0) + 1);
  }
  const keyArchives = current ? archiveCounts.get(current.id) ?? 0 : 0;
  const unexported = data.keys.filter((key) => !key.savedAt && archiveCounts.has(key.id));
  const singleKey = unexported.length === 1 ? unexported[0] : undefined;
  const waiting = pending.filter((row) => !row.startedAt || !running);
  const failedBeforeStart = data.requests.filter((row) => row.finishedAt && row.result !== "ok" && !row.archiveId
    && !data.archives.some((archive) => archive.result === row.result && archive.createdAt >= (row.startedAt ?? row.createdAt) && archive.createdAt <= row.finishedAt!));
  const createdTimes = [...waiting, ...failedBeforeStart, ...data.archives].map((row) => row.createdAt);
  return (
    <section className={layout.page}>
      <PageHeader title="백업"
        actions={<>
          <Link className={buttonClassName({ variant: "secondary" })} href={`${BACKUPS}/restore`}>복원 방법</Link>
          {blocked ? <Button type="button" disabled pending={activeRun} pendingLabel="백업 중…">
            {!data.storage.code && pending.length ? "백업 대기 중" : "지금 백업"}
          </Button>
            : <Link className={buttonClassName({ variant: "primary" })} href={`${BACKUPS}/new`}>지금 백업</Link>}
        </>} />
      <RestoreNotice record={restore} openHolds={openHolds} />
      <RunHealth data={data} />
      {unexported.length > 0 && <Banner tone="warning"
        title={singleKey ? singleKey.current ? "백업 키를 아직 내보내지 않았습니다" : "이전 백업 키를 아직 내보내지 않았습니다"
          : `백업 키 ${unexported.length}개를 아직 내보내지 않았습니다`}
        action={<Link className={buttonClassName({ variant: "secondary", size: "sm" })}
          href={singleKey ? `${BACKUPS}/keys/${singleKey.id}/export` : `${BACKUPS}/keys`}>
          {singleKey ? "키 내보내기" : "키 관리"}
        </Link>}>
        {singleKey && !singleKey.current
          ? `이 서버의 백업 ${archiveCounts.get(singleKey.id)}개를 복원하려면 이전 키(${singleKey.id.slice(0, 8)})가 필요합니다. 키를 내보내 서버 밖에 보관하세요.`
          : "키를 내보내 서버 밖에 보관하세요. 키 없이는 복원할 수 없습니다."}
      </Banner>}
      <Surface title="상태" flush>
        <SettingRows>
          <SettingRow label="자동 백업"
            status={<StatusBadge tone={data.settings.enabled ? "success" : "neutral"}>{data.settings.enabled ? "켜짐" : "꺼짐"}</StatusBadge>}
            detail={<>매일 <strong className={styles.scheduleTime}>{data.settings.localTime}</strong>
                {regularAt ? <> · 다음 정기 실행 <Time value={regularAt} precision="minutes" /></>
                  : <ZoneSuffix text={zoneLabel(Date.now(), zone)} />}
                {" · "}예약 백업 {data.settings.keepScheduled}개 보관
                {retryAt && <span className={styles.scheduleRetry}>
                  기록된 재시도 <Time value={retryAt} precision="minutes" />{retryElapsed && " · 지난 시각"}
                </span>}</>}
            action={<Link className={buttonClassName({ variant: "secondary", size: "sm" })} href={`${BACKUPS}/settings`}>설정</Link>} />
          <SettingRow label="저장 위치"
            detail={data.storage.readOnlyHostMount ? "호스트 폴더 · 읽기 전용으로 연결됨" : <>
              {!hostFolder && "앱 볼륨 안 "}<code>{data.settings.location}</code>{hostFolder && "에 연결된 폴더"}
              {data.storage.freeBytes !== null && <> · 남은 공간 {backupSize(data.storage.freeBytes)}</>}
            </>}
            status={<BackupStorageStatus data={data} />}
            message={hostFolder ? <div className={styles.storageNote}>
              <Icon name="info" />
              <span>호스트 폴더가 이 서버의 같은 디스크라면 그 디스크와 함께 사라집니다. 다른 디스크나 NAS를 연결하거나 백업을 내려받아 두세요.</span>
            </div> : undefined} />
          <SettingRow label="백업 키" status={current && <KeyStatus keyInfo={current} archiveCount={keyArchives} />} detail={current ? <>
            키 {current.id}{current.savedAt
              ? <> · <Time value={current.savedAt} precision="date" /> 내보냄</>
              : keyArchives === 0 ? " · 지금 내보내 서버 밖에 보관하세요." : null}
          </> : "아직 키를 만들지 않았습니다."}
            action={<Link className={buttonClassName({ variant: "secondary", size: "sm" })} href={`${BACKUPS}/keys`}>키 관리</Link>} />
        </SettingRows>
      </Surface>
      <Surface title="백업 목록" flush>
        <Table label="백업 목록" density="comfortable" narrow="stacked">
          <thead><Tr><Th>만든 때<ZoneLabel values={createdTimes} /></Th><Th>종류</Th><Th align="end">크기</Th><Th>결과</Th><Th>키</Th></Tr></thead>
          <tbody>
            {!data.archives.length && !waiting.length && !failedBeforeStart.length && <Tr><Td colSpan={5}><EmptyState title="아직 백업이 없습니다" /></Td></Tr>}
            {[...waiting, ...failedBeforeStart].map((row) => <Tr key={row.id}>
              <Td cell="primary"><Time value={row.createdAt} column={createdTimes} /></Td>
              <Td label="종류"><span className={styles.cellValue}><StatusBadge tone="neutral" size="sm" dot={false}>수동</StatusBadge>{row.label && <span className={styles.cellQualifier}>{row.label}</span>}</span></Td><Td label="크기" numeric>—</Td>
              <Td cell="status" label="결과"><ArchiveStatus result={row.result ?? "waiting"} /></Td><Td label="키" wrap>—</Td>
            </Tr>)}
            {data.archives.map((row) => <Tr key={row.id}>
              <Td cell="primary"><Link href={`${BACKUPS}/${row.id}`}><Time value={row.createdAt} column={createdTimes} /></Link></Td>
              <Td label="종류"><span className={styles.cellValue}><StatusBadge tone="neutral" size="sm" dot={false}>{KIND[row.kind]}</StatusBadge>{row.label && <span className={styles.cellQualifier}>{row.label}</span>}</span></Td>
              <Td label="크기" numeric>{backupSize(row.sizeBytes)}</Td>
              <Td cell="status" label="결과"><span className={styles.cellValue}><ArchiveStatus result={row.result} />{row.filePresent || row.result !== "verified" ? null : <span className={styles.cellQualifier}>이 서버에 파일 없음</span>}</span></Td>
              <Td label="키" wrap>{row.keyId ? row.keyId.slice(0, 8) : "—"}</Td>
            </Tr>)}
          </tbody>
        </Table>
      </Surface>
    </section>
  );
}
