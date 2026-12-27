import { Banner, StatusBadge } from "@repo/ui";
import { Time } from "@/components/time/time";
import { HOST_BACKUP_FOLDER, backupReason, backupSize, runBanner, type BackupSchema } from "./backup-api";
import styles from "./backup.module.css";

type List = BackupSchema<"BackupList">;

export function RunHealth({ data }: { data: List }) {
  const reason = backupReason(data.settings.lastResult);
  switch (runBanner(data)) {
    case "backup_disk_full": return <Banner tone="error" title="저장 공간이 부족해 백업을 만들 수 없습니다">
      남은 공간 {backupSize(data.storage.freeBytes)}, 필요한 공간 약 {backupSize(data.storage.requiredBytes)}입니다.
      디스크 공간을 늘리거나, 필요 없는 백업을 내려받은 뒤 지우세요.
    </Banner>;
    case "backup_location_unavailable": return <Banner tone="error" title="백업 저장 위치를 쓸 수 없습니다">
      {data.storage.readOnlyHostMount
        ? <><code>{data.settings.location}</code>에 연결된 호스트 폴더가 읽기 전용입니다. 쓰기 가능하게 다시 연결한 뒤 컨테이너를 다시 시작하세요.</>
        : "폴더가 연결되어 있고 쓰기 가능한지 확인하세요. 다른 볼륨 안에 중첩한 마운트도 사용할 수 없습니다."}
    </Banner>;
    case "stale": return <Banner tone="warning" title="48시간 넘게 백업에 성공하지 못했습니다">
      <p>{data.settings.lastSuccessAt ? <>마지막 성공은 <Time value={data.settings.lastSuccessAt} />입니다.</> : "아직 성공한 백업이 없습니다."}
        {reason && data.settings.lastResult !== "verified" ? <> 마지막 실패 이유는 「{reason.replace(/\.$/, "")}」입니다.</> : null}</p>
      {reason && data.settings.lastResult !== "verified" && <p className={styles.bannerQualifier}>오류 코드 <code>{data.settings.lastResult}</code></p>}
    </Banner>;
    case "failed": return <Banner tone="error" title="마지막 백업에 실패했습니다">
      <p>{reason}</p>
      <p className={styles.bannerQualifier}>오류 코드 <code>{data.settings.lastResult}</code></p>
    </Banner>;
    default: return null;
  }
}

export function BackupStorageStatus({ data }: { data: List }) {
  const { code } = data.storage;
  const hostFolder = data.settings.location === HOST_BACKUP_FOLDER;
  return (
    <StatusBadge tone={code ? "error" : "success"}>
      {code === "backup_disk_full" ? "공간 부족" : code ? "사용할 수 없음" : hostFolder ? "호스트 폴더" : "기본 폴더"}
    </StatusBadge>
  );
}
