"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import {
  Banner, Button, EmptyState, Icon, PageHeader, SettingRow, SettingRows, StatusBadge,
  Surface, Table, Td, Th, Tr, buttonClassName, linkClassName,
} from "@repo/ui";
import { HistoryTime } from "@/components/history/history-time";
import { useToast } from "@/components/notifications/toast-provider";
import layout from "@/components/page-layout.module.css";
import styles from "./backup.module.css";
import { RestoreNotice, type RestoreRecord } from "./restore-notice";
import { ArchiveStatus, KeyStatus } from "./backup-views";
import { BACKUPS, HOST_BACKUP_FOLDER, KIND, backupReason, backupRequest, backupSize, runBanner, type BackupSchema } from "./backup-api";

type List = BackupSchema<"BackupList">;

function NextBackup({ timeZone, nextRunAt }: Pick<List["settings"], "timeZone" | "nextRunAt">) {
  if (!nextRunAt) return null;
  try {
    const format = new Intl.DateTimeFormat("ko-KR", { timeZone, dateStyle: "medium", timeStyle: "short" });
    return <time dateTime={nextRunAt}>{format.format(new Date(nextRunAt))}</time>;
  } catch {
    return <HistoryTime iso={nextRunAt} />;
  }
}

function RunHealth({ data }: { data: List }) {
  const reason = backupReason(data.settings.lastResult);
  const retry = data.settings.enabled ? data.settings.retryAt ?? data.settings.nextRunAt : null;
  const latestFailure = data.archives.find((archive) => !archive.historical && archive.result === data.settings.lastResult);
  switch (runBanner(data)) {
    case "backup_disk_full": return <Banner tone="error" title="저장 공간이 부족해 백업을 만들 수 없습니다">
      남은 공간 {backupSize(data.storage.freeBytes)}, 필요한 공간 약 {backupSize(data.storage.requiredBytes)}입니다.
      디스크 공간을 늘리거나, 필요 없는 백업을 내려받은 뒤 지우세요.
      {retry && <> 공간이 생기면 예약 백업은 다음 시도(<HistoryTime iso={retry} precision="clock" />) 때 다시 만듭니다.</>}
    </Banner>;
    case "backup_location_unavailable": return <Banner tone="error" title="백업 저장 위치를 쓸 수 없습니다">
      {data.storage.readOnlyHostMount
        ? <><code>{data.settings.location}</code>에 연결된 호스트 폴더가 읽기 전용입니다. 그동안 새 백업을 만들 수 없고, 이 폴더의 백업을 내려받을 수 없습니다. 쓰기 가능하게 다시 연결한 뒤 컨테이너를 다시 시작하세요.</>
        : "폴더가 연결되어 있고 쓰기 가능한지 확인하세요. 다른 볼륨 안에 중첩한 마운트도 사용할 수 없습니다."}
    </Banner>;
    case "stale": return <Banner tone="warning" title="48시간 넘게 자동 백업에 성공하지 못했습니다">
      <p>{data.settings.lastSuccessAt ? <>마지막 성공은 <HistoryTime iso={data.settings.lastSuccessAt} />입니다.</> : "아직 성공한 백업이 없습니다."}
        {reason && data.settings.lastResult !== "verified" ? <> 마지막 이유는 「{reason.replace(/\.$/, "")}」입니다.</> : null}
        {retry && <> 다음 시도는 <HistoryTime iso={retry} />입니다.</>}</p>
      {reason && data.settings.lastResult !== "verified" && <p className={styles.bannerQualifier}>오류 코드 <code>{data.settings.lastResult}</code></p>}
    </Banner>;
    case "failed": return <Banner tone="error" title="마지막 백업에 실패했습니다">
      <p>{latestFailure && <><HistoryTime iso={latestFailure.createdAt} /> {KIND[latestFailure.kind]} 백업 — </>}
        {reason}{latestFailure && !latestFailure.filePresent ? " 만들던 파일은 지웠고, 기존 백업은 그대로입니다." : " 기존 백업은 그대로입니다."}
        {data.settings.retryAt && <> <HistoryTime iso={data.settings.retryAt} precision="clock" />에 다시 시도합니다.</>}</p>
      <p className={styles.bannerQualifier}>오류 코드 <code>{data.settings.lastResult}</code></p>
    </Banner>;
    default: return null;
  }
}

export function BackupList({ initial, requestId, restore = null }: { initial: List; requestId?: string; restore?: RestoreRecord | null }) {
  const [data, setData] = useState(initial);
  const [observed, setObserved] = useState(requestId);
  const { toast } = useToast();
  const pending = data.requests.filter((row) => !row.finishedAt);
  const running = data.archives.some((row) => row.result === "running" && !row.historical);
  const activeRun = running && !data.storage.code;
  const blocked = !!data.storage.code || running || pending.length > 0;
  const hostFolder = data.settings.location === HOST_BACKUP_FOLDER;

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
            const created = archive && new Intl.DateTimeFormat("ko-KR", { dateStyle: "medium", timeStyle: "short" })
              .format(new Date(archive.createdAt));
            toast({ key: finished.id, severity: "success", title: "백업을 만들었습니다",
              body: archive && `${created} 수동 백업 · ${backupSize(archive.sizeBytes)}` });
          } else {
            toast({ key: finished.id, severity: "error", title: "백업에 실패했습니다",
              body: `${backupReason(finished.result) ?? "백업을 만들지 못했습니다."} 기존 백업은 그대로입니다.` });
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
  const keyArchives = data.archives.filter((row) => row.filePresent && row.keyId === current?.id).length;
  const waiting = pending.filter((row) => !row.startedAt || !running);
  const failedBeforeStart = data.requests.filter((row) => row.finishedAt && row.result !== "ok" && !row.archiveId
    && !data.archives.some((archive) => archive.result === row.result && archive.createdAt >= (row.startedAt ?? row.createdAt) && archive.createdAt <= row.finishedAt!));
  return (
    <section className={layout.page}>
      <PageHeader title="백업" description="데이터베이스와 데이터 키를 암호화한 파일 하나로 저장합니다. 복원은 서버에서 명령으로 합니다."
        actions={<>
          <Link className={buttonClassName({ variant: "secondary" })} href={`${BACKUPS}/restore`}>복원 방법</Link>
          {blocked ? <Button type="button" disabled aria-busy={activeRun || undefined}>
            {activeRun ? <><Icon name="loaderCircle" />백업 중…</> : !data.storage.code && pending.length ? "백업 대기 중" : "지금 백업"}
          </Button>
            : <Link className={buttonClassName({ variant: "primary" })} href={`${BACKUPS}/new`}>지금 백업</Link>}
        </>} />
      <RestoreNotice record={restore} />
      <RunHealth data={data} />
      {current && !current.savedAt && keyArchives > 0 && <Banner tone="warning" title="백업 키를 아직 내보내지 않았습니다"
        action={<Link className={buttonClassName({ variant: "secondary", size: "sm" })} href={`${BACKUPS}/keys/${current.id}/export`}>키 내보내기</Link>}>
        백업 {keyArchives}개가 키 <code>{current.id}</code>로 암호화돼 있습니다. 이 서버를 잃으면 키 없이는 복원할 수 없으니, 키를 내보내 서버 밖에 보관하세요.
      </Banner>}
      <Surface title="상태" flush>
        <SettingRows>
          <SettingRow label="자동 백업"
            status={<StatusBadge tone={data.settings.enabled ? "success" : "neutral"}>{data.settings.enabled ? "켜짐" : "꺼짐"}</StatusBadge>}
            detail={data.settings.enabled
              ? <>매일 <strong className={styles.scheduleTime}>{data.settings.localTime}</strong> ({data.settings.timeZone})
                {data.settings.retryAt ? <> · 다음 시도 <NextBackup timeZone={data.settings.timeZone} nextRunAt={data.settings.retryAt} /></>
                  : data.settings.nextRunAt && <> · 다음 실행 <NextBackup timeZone={data.settings.timeZone} nextRunAt={data.settings.nextRunAt} /></>}
                {" · "}예약 백업 {data.settings.keepScheduled}개 보관</>
              : "자동으로 만드는 백업이 없습니다. 「지금 백업」이나 서버 명령으로 만든 백업만 남습니다."}
            action={<Link className={buttonClassName({ variant: "secondary", size: "sm" })} href={`${BACKUPS}/settings`}>설정</Link>} />
          <SettingRow label="저장 위치"
            detail={data.storage.readOnlyHostMount ? "호스트 폴더 · 읽기 전용으로 연결됨" : <>
              {!hostFolder && "앱 볼륨 안 "}<code>{data.settings.location}</code>{hostFolder && "에 연결된 폴더"}
              {data.storage.freeBytes !== null && <> · 남은 공간 {backupSize(data.storage.freeBytes)}</>}
            </>}
            status={<StatusBadge tone={data.storage.code ? "error" : "success"}>{data.storage.code === "backup_disk_full" ? "공간 부족" : data.storage.code ? "사용할 수 없음" : hostFolder ? "호스트 폴더" : "기본 폴더"}</StatusBadge>}
            message={<div className={styles.storageNote}>
              <Icon name="info" />
              <span>{hostFolder
                ? "호스트 폴더가 이 서버의 같은 디스크라면 그 디스크와 함께 사라집니다. 다른 디스크나 NAS를 연결하거나 백업을 내려받아 두세요."
                : <>이 서버의 디스크에만 있는 백업은 디스크를 잃거나 앱 볼륨을 지우면 함께 사라집니다. 백업을 내려받아 두거나, 다른 디스크의 호스트 폴더를 연결하세요.{" "}
                  <Link className={linkClassName()} href={`${BACKUPS}/settings#backup-location`}>호스트 폴더 연결 방법</Link></>}</span>
            </div>} />
          <SettingRow label="백업 키" status={current && <KeyStatus keyInfo={current} archiveCount={keyArchives} />} detail={current ? <>
            키 {current.id}{current.savedAt
              ? <> · <HistoryTime iso={current.savedAt} precision="calendar" /> 내보냄</>
              : keyArchives > 0 ? <> · 이 서버의 백업 {keyArchives}개가 이 키로 암호화돼 있습니다.</>
                : " · 백업을 복원하려면 이 키가 필요합니다. 첫 백업을 만든 뒤 내보내세요."}
          </> : "아직 키를 만들지 않았습니다."}
            action={<Link className={buttonClassName({ variant: "secondary", size: "sm" })} href={`${BACKUPS}/keys`}>키 관리</Link>} />
        </SettingRows>
      </Surface>
      <Surface title="백업 목록" flush>
        <Table label="백업 목록" density="comfortable" narrow="stacked">
          <thead><Tr><Th>만든 시각</Th><Th>종류</Th><Th align="end">크기</Th><Th>결과</Th><Th>키</Th></Tr></thead>
          <tbody>
            {!data.archives.length && !waiting.length && !failedBeforeStart.length && <Tr><Td colSpan={5}><EmptyState title="아직 백업이 없습니다" description={<>「지금 백업」을 누르거나 자동 백업을 켜면 여기에 나옵니다. 서버에서 <code>nwui-backup create</code>로 만든 백업도 여기에 나옵니다.</>} /></Td></Tr>}
            {[...waiting, ...failedBeforeStart].map((row) => <Tr key={row.id}>
              <Td cell="primary"><HistoryTime iso={row.createdAt} /></Td>
              <Td label="종류"><span className={styles.cellValue}><StatusBadge tone="neutral" size="sm" dot={false}>수동</StatusBadge>{row.label && <span className={styles.cellQualifier}>{row.label}</span>}</span></Td><Td label="크기" numeric>—</Td>
              <Td cell="status" label="결과"><ArchiveStatus result={row.result ?? "waiting"} /></Td><Td label="키" wrap>—</Td>
            </Tr>)}
            {data.archives.map((row) => <Tr key={row.id}>
              <Td cell="primary"><Link href={`${BACKUPS}/${row.id}`}><HistoryTime iso={row.createdAt} /></Link></Td>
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
